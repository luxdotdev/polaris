import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { connectRpc, socketTransport } from "@polaris/client";
import {
  ApprovalDecision,
  type Capability,
  Command,
  CommandRejected,
  DomainEvent,
  HarnessAvailability,
  HostHarnesses,
  HostStreamItem,
  Model,
  RequestId,
  Sequence,
  SessionId,
  SessionPlacement,
  type SessionStreamItem,
  SubagentId,
  SubagentSource,
  type Turn,
  TurnItem,
  TurnTrigger,
  sessionNeedsYou,
} from "@polaris/protocol";
import { Effect, Exit, Fiber, Layer, Predicate, Schema, Stream } from "effect";
import { ConstellationHarness } from "../constellation/composition/attachments.ts";
import { attachmentProvider } from "../constellation/composition/provider.ts";
import { ConstellationOwner } from "../constellation/runtime.ts";
import { TransferStorage } from "../constellation/transfers/storage.ts";
import { HOST } from "../engine/constellation.testing.ts";
import { Engine } from "../engine/Engine.ts";
import { EngineRpcHandlers } from "../engine/rpc.ts";
import { authorizeSessionActor } from "../engine/sessionActor.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "../engine/testing.ts";
import { Availability } from "../harness/availability/Availability.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { HarnessModelLists } from "../harness/HarnessRpcs.ts";
import { mcpHttp } from "../mcp/http.ts";
import {
  recordForegroundResult,
  waitForForegroundReceipt,
} from "../mcp/sessions/subagents.testing.ts";
import { fakeCommands } from "../mcp/testing.ts";
import { McpTokens } from "../mcp/tokens.ts";
import { HarnessRegistry, ServiceError } from "../services.ts";
import { EventStore } from "../store/EventStore.ts";
import { daemonCapabilities } from "../transport/serve.ts";
import { startServer } from "../transport/server.ts";
import { TEST_USER_KEY } from "../transport/userAccess.testing.ts";
import { UsageIndex } from "../usage/service.ts";
import { VisualsSettingsStore } from "../visuals/index.ts";
import { SubagentSettingsPath } from "./spawn/routing.ts";

const PARENT = SessionId.make("e2e-parent-claude");

const CLAUDE_MODEL = "claude-opus-5-5";

const FX_MODEL = "gpt-6.2-sol";

const NEON_MODEL = "gemini-4-neon-medium";

const CAPABLE_CAPS: ReadonlyArray<Capability> = [
  "session.subagents",
  "session.polaris-subagents",
  "constellation.navigator",
];

const LEGACY_CAPS: ReadonlyArray<Capability> = ["session.subagents"];

const NAVIGATOR_ONLY_CAPS: ReadonlyArray<Capability> = [
  "session.subagents",
  "constellation.navigator",
];

const StartedPayload = Schema.decodeUnknownSync(
  Schema.Struct({
    started: Schema.NonEmptyArray(Schema.Struct({ name: Schema.String, sessionId: SessionId })),
  })
);

const toolText = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  JSON.stringify(result.content);

const makeDriver = (kind: "claude" | "fx" | "antigravity", model: string, name: string) => {
  const fake = makeFakeDriver(kind, {
    constellations: true,
    onInterrupt: (session) => {
      const last = session.turns.at(-1);

      return last === undefined
        ? []
        : [HarnessEvent.TurnEnded({ turnId: last.turnId, status: "interrupted", error: null })];
    },
  });

  return {
    ...fake,
    driver: {
      ...fake.driver,
      listModels: Effect.succeed([
        new Model({
          id: model,
          name,
          description: null,
          isDefault: true,
          efforts: ["medium", "high"],
          defaultEffort: "medium",
        }),
      ]),
    },
  };
};

type FakeDriver = ReturnType<typeof makeDriver>;

type FakeSession = NonNullable<ReturnType<FakeDriver["latest"]>>;

const connectMcp = (url: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const client = new Client({ name: "polaris-subagents-e2e", version: "1" });

      // SAFETY: SDK Transport differs from StreamableHTTPClientTransport only in optional sessionId.
      await client.connect(new StreamableHTTPClientTransport(new URL(url)) as Transport);

      return client;
    }),
    (client) => Effect.promise(() => client.close())
  );

const callSubagent = (client: Client, args: typeof Schema.JsonObject.Type) =>
  Effect.promise(() => client.callTool({ name: "subagent", arguments: args }));

const completeHarnessTurn = (harness: FakeSession, reply?: string) => {
  const turn = harness.turns.at(-1);

  if (turn === undefined) throw new Error("missing harness turn");

  if (reply !== undefined) {
    harness.emit(
      HarnessEvent.ItemCompleted({
        turnId: turn.turnId,
        item: TurnItem.cases.AssistantMessage.make({ id: `msg-${turn.turnId}`, text: reply }),
      })
    );
  }

  harness.emit(HarnessEvent.TurnEnded({ turnId: turn.turnId, status: "completed", error: null }));
};

const completeTurn = (fake: FakeDriver, sessionId: SessionId, reply?: string) => {
  const harness = fake.latest(sessionId);

  if (harness === undefined) throw new Error(`missing harness session for ${sessionId}`);
  completeHarnessTurn(harness, reply);
};

type FeedItem = HostStreamItem | SessionStreamItem;

const feedEvents = (items: ReadonlyArray<FeedItem>) =>
  items.flatMap((item) => (Predicate.isTagged(item, "Event") ? [item.envelope.event] : []));

const watchFeed = <A extends FeedItem, E>(stream: Stream.Stream<A, E>) =>
  Effect.gen(function* () {
    const items: Array<A> = [];
    yield* stream.pipe(
      Stream.runForEach((item) => Effect.sync(() => void items.push(item))),
      Effect.forkScoped
    );
    yield* waitUntil(() => items.some((item) => Predicate.isTagged(item, "Synchronized")));

    return items;
  });

const collectReplay = <A extends FeedItem, E>(stream: Stream.Stream<A, E>) =>
  stream.pipe(
    Stream.takeUntil((item) => Predicate.isTagged(item, "Synchronized")),
    Stream.runCollect
  );

const takeSnapshot = <A extends FeedItem, E>(stream: Stream.Stream<A, E>) =>
  stream.pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.map(([first]) => {
      if (!Predicate.isTagged(first, "Snapshot")) throw new Error("expected a Snapshot");

      return first;
    })
  );

const isPolarisRowEvent = (event: DomainEvent) =>
  (DomainEvent.guards.SubagentStarted(event) || DomainEvent.guards.SubagentEnded(event)) &&
  Predicate.isTagged(event.subagent.source, "Polaris");

const requestedApprovals = (items: ReadonlyArray<FeedItem>) =>
  feedEvents(items).filter(DomainEvent.guards.ApprovalRequested);

const reportTurnStarted = (items: ReadonlyArray<FeedItem>) =>
  feedEvents(items)
    .filter(DomainEvent.guards.TurnStarted)
    .find(({ turn }) => turn.sessionId === PARENT && turn.index === 1)?.turn;

const setupDaemon = () => {
  const claude = makeDriver("claude", CLAUDE_MODEL, "Claude Opus 5.5");
  const fx = makeDriver("fx", FX_MODEL, "GPT 6.2 Sol");
  const antigravity = makeDriver("antigravity", NEON_MODEL, "Gemini 4 Neon");
  const drivers = [claude, fx, antigravity];
  const root = tempDir();
  const settingsPath = join(root, "host-settings.json");

  const engine = engineLayer({
    filename: join(root, "state.sqlite"),
    fakes: makeFakes(),
    drivers,
  }).pipe(Layer.provideMerge(ConstellationHarness.layer));

  const layer = attachmentProvider.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        engine,
        Layer.succeed(ConstellationOwner)(HOST),
        Layer.succeed(SubagentSettingsPath)(() => settingsPath),
        TransferStorage.layer(join(root, "transfers.sqlite")),
        McpTokens.layer(join(root, "mcp.sqlite")),
        VisualsSettingsStore.file(join(root, "visuals-settings.json")),
        HarnessModelLists.layer.pipe(
          Layer.provideMerge(
            Layer.succeed(HarnessRegistry)({
              all: Effect.succeed(drivers.map((fake) => fake.driver)),
              get: (kind) => {
                const found = drivers.find((d) => d.driver.kind === kind);

                return found === undefined
                  ? Effect.fail(new ServiceError({ service: "harness", message: "missing driver" }))
                  : Effect.succeed(found.driver);
              },
            })
          )
        ),
        Layer.succeed(UsageIndex)({
          refresh: () => Effect.void,
          query: () => Effect.die("unexpected Usage query"),
          responses: () => Effect.die("unexpected Usage responses"),
          changes: () => Stream.empty,
          planLimits: Effect.succeed([]),
        }),
        Layer.succeed(Availability)({
          get: () =>
            Effect.succeed(
              new HostHarnesses({
                checkedAt: new Date().toISOString(),
                harnesses: drivers.map(
                  ({ driver }) =>
                    new HarnessAvailability({
                      harness: driver.kind,
                      status: "ready",
                      version: "fake",
                      minVersion: "fake",
                      detail: null,
                      signInArgv: null,
                      signInKind: null,
                      olderThanTested: null,
                    })
                ),
              })
            ),
          changes: Stream.empty,
        })
      )
    )
  );

  const boot = Effect.gen(function* () {
    const engineSvc = yield* Engine;
    const store = yield* EventStore;
    const { commands } = fakeCommands();

    const { origin } = yield* mcpHttp(commands, 0, undefined, () => ({
      model: null,
      effort: null,
      permissionMode: "supervised",
    }));

    yield* (yield* ConstellationHarness).install(origin, commands);

    const server = yield* startServer({
      root,
      socketPath: join(root, "d.sock"),
      lockPath: join(root, "d.lock"),
      capabilities: daemonCapabilities,
      handlers: EngineRpcHandlers.pipe(Layer.provide(Layer.succeed(Engine, engineSvc))),
      authorizeActor: (actor, request) =>
        authorizeSessionActor(actor, request).pipe(Effect.provideService(Engine, engineSvc)),
    });

    const connectClient = (name: string, capabilities: ReadonlyArray<Capability>) =>
      Effect.gen(function* () {
        const { client } = yield* connectRpc(yield* socketTransport(server.socketPath));

        const hello = yield* client.hello({
          clientName: name,
          clientVersion: "1.0.0",
          deviceLabel: name,
          capabilities,
          ...TEST_USER_KEY,
        });

        const dispatch = (command: Command) => client.dispatch({ commandId: cid(), command });

        return { client, hello, dispatch };
      });

    const owner = yield* connectClient("capable-client", CAPABLE_CAPS);
    const repo = fakeRepo();
    yield* owner.dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    const workspaceId = [...(yield* store.model).workspaces.keys()][0]!;
    yield* owner.dispatch(
      Command.cases.StartSession.make({
        sessionId: PARENT,
        workspaceId,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: CLAUDE_MODEL,
        effort: null,
        prompt: "Coordinate helpers across Harnesses",
        attachments: [],
      })
    );
    yield* waitUntil(() => claude.latest(PARENT)?.turns.length === 1);
    const mcpUrl = claude.latest(PARENT)?.options.constellations?.[0]?.url;

    if (mcpUrl === undefined) return yield* Effect.die("Claude parent did not receive Polaris MCP");
    const mcp = yield* connectMcp(mcpUrl);

    return { owner, connectClient, mcp, claude, fx, antigravity, store };
  });

  return { layer, boot };
};

type RpcConn = Effect.Success<ReturnType<typeof setupDaemon>["boot"]>["owner"];

const assertReportTurn = (turn: Turn | undefined, capable: boolean) => {
  expect(turn).toMatchObject({ sessionId: PARENT, index: 1 });

  if (capable) expect(TurnTrigger.guards.SubagentsReported(turn?.trigger)).toBe(true);
  else expect(turn?.trigger ?? null).toBeNull();
};

const assertClientViews = Effect.fnUntraced(function* (
  [conn, capable, liveHost, liveSession]: readonly [
    RpcConn,
    boolean,
    ReadonlyArray<HostStreamItem>,
    ReadonlyArray<SessionStreamItem>,
  ],
  cursor: Sequence,
  harnessSubagent: SubagentId,
  childIds: ReadonlySet<SessionId>,
  approval: {
    id: RequestId;
    sessionId: SessionId;
    subagent: { sessionId: SessionId; name: string };
  }
) {
  const hostReplay = yield* collectReplay(conn.client.subscribeHost({ afterSequence: cursor }));

  for (const items of [liveHost, hostReplay]) {
    const created = feedEvents(items).filter(DomainEvent.guards.SessionCreated);
    expect(new Set(created.map(({ session }) => session.id))).toEqual(
      new Set(capable ? [] : childIds)
    );

    const approvals = items
      .filter(HostStreamItem.guards.Event)
      .filter(({ envelope }) => DomainEvent.guards.ApprovalRequested(envelope.event));

    expect(approvals).toMatchObject([{ envelope: { event: { request: approval } } }]);
    expect(approvals[0]?.approvalSessionId).toBe(capable ? PARENT : undefined);
    expect(feedEvents(items).some(isPolarisRowEvent)).toBe(capable);
    assertReportTurn(reportTurnStarted(items), capable);
  }

  const sessionReplay = yield* collectReplay(
    conn.client.subscribeSession({ sessionId: PARENT, afterSequence: cursor, turnLimit: 10 })
  );

  for (const items of [liveSession, sessionReplay]) {
    expect(requestedApprovals(items)).toMatchObject(capable ? [{ request: approval }] : []);
    expect(feedEvents(items).some(isPolarisRowEvent)).toBe(capable);
    assertReportTurn(reportTurnStarted(items), capable);
  }

  const snap = yield* takeSnapshot(
    conn.client.subscribeSession({ sessionId: PARENT, afterSequence: null, turnLimit: 10 })
  );

  if (!("turns" in snap)) throw new Error("expected session snapshot");

  const page = yield* conn.client["session.turns"]({
    sessionId: PARENT,
    beforeIndex: 2,
    limit: 5,
  });

  for (const { turns } of [snap, page]) {
    const roster = turns[0]!.subagents.map(({ subagent }) => subagent);
    expect(roster.map(({ id }) => id)).toContain(harnessSubagent);
    expect(roster.filter(({ source }) => Predicate.isTagged(source, "Polaris"))).toHaveLength(
      capable ? childIds.size : 0
    );
    assertReportTurn(turns[1]?.turn, capable);
  }
});

test("advertises session.polaris-subagents, fans out across fx/Antigravity/Claude, folds reports, routes Approvals, and downgrades older Clients", () => {
  const { layer, boot } = setupDaemon();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { owner, connectClient, mcp, claude, fx, antigravity, store } = yield* boot;
        expect(owner.hello.capabilities).toContain("session.polaris-subagents");

        const legacy = yield* connectClient("legacy-client", LEGACY_CAPS);
        const navOnly = yield* connectClient("navigator-only-client", NAVIGATOR_ONLY_CAPS);
        expect(legacy.hello.capabilities).toContain("session.polaris-subagents");

        const parentTurnId = claude.latest(PARENT)!.turns[0]!.turnId;
        const harnessSub = SubagentId.make("native-explore");
        claude.latest(PARENT)!.emit(
          HarnessEvent.SubagentStarted({
            turnId: parentTurnId,
            subagentId: harnessSub,
            parentItemId: null,
            title: "Native scan",
            agent: "Explore",
            model: "haiku",
            background: true,
          })
        );
        yield* waitFor((m) => m.sessions.get(PARENT)?.subagents.has(harnessSub) === true);

        const cursor = Sequence.make((yield* store.model).sequence);
        const capHost = yield* watchFeed(owner.client.subscribeHost({ afterSequence: null }));

        const capSess = yield* watchFeed(
          owner.client.subscribeSession({ sessionId: PARENT, afterSequence: null, turnLimit: 10 })
        );

        const legHost = yield* watchFeed(legacy.client.subscribeHost({ afterSequence: null }));

        const legSess = yield* watchFeed(
          legacy.client.subscribeSession({
            sessionId: PARENT,
            afterSequence: null,
            turnLimit: 10,
          })
        );

        const navHost = yield* watchFeed(navOnly.client.subscribeHost({ afterSequence: null }));

        const navSess = yield* watchFeed(
          navOnly.client.subscribeSession({
            sessionId: PARENT,
            afterSequence: null,
            turnLimit: 10,
          })
        );

        const fanout = yield* callSubagent(mcp, {
          start: [
            { model: FX_MODEL, prompt: "Check concurrency" },
            { model: NEON_MODEL, prompt: "Audit imports" },
            { model: CLAUDE_MODEL, prompt: "Review layout" },
          ],
        });

        expect(fanout.isError).toBe(false);
        const spawned = StartedPayload(fanout.structuredContent).started;
        expect(spawned).toHaveLength(3);
        const fxChild = spawned[0];
        const neonChild = spawned[1]!;
        const claudeChild = spawned[2]!;
        const childIds = new Set(spawned.map(({ sessionId }) => sessionId));

        yield* waitUntil(
          () =>
            fx.latest(fxChild.sessionId)?.turns.length === 1 &&
            antigravity.latest(neonChild.sessionId)?.turns.length === 1 &&
            claude.latest(claudeChild.sessionId)?.turns.length === 1
        );

        // Capable Clients get nested rows; legacy owner Clients get standalone sessions.
        const capSnap = yield* takeSnapshot(owner.client.subscribeHost({ afterSequence: null }));
        const legSnap = yield* takeSnapshot(legacy.client.subscribeHost({ afterSequence: null }));

        if (!("sessions" in capSnap) || !("sessions" in legSnap))
          throw new Error("expected Host snapshot");
        expect(capSnap.sessions.map((s) => s.session.id)).toEqual([PARENT]);
        expect(new Set(legSnap.sessions.map((s) => s.session.id))).toEqual(
          new Set([PARENT, ...childIds])
        );
        expect(
          capSnap.sessions[0]!.subagents.filter((row) =>
            Predicate.isTagged(row.source, "Polaris")
          ).map((row) =>
            SubagentSource.match(row.source!, {
              Harness: () => "",
              Polaris: (p) => p.harness,
            })
          )
        ).toEqual(["fx", "antigravity", "claude"]);
        const legacyParent = legSnap.sessions.find(({ session }) => session.id === PARENT);
        expect(legacyParent?.subagents.map((row) => row.id)).toEqual([harnessSub]);

        const legacyChildFeed = legacy.client.subscribeSession({
          sessionId: neonChild.sessionId,
          afterSequence: null,
          turnLimit: 5,
        });

        const legChild = yield* watchFeed(legacyChildFeed);

        // The legacy Client sees and answers the Approval directly on the child.
        const approvalId = RequestId.make("neon-cmd-approval");
        const neonHarness = antigravity.latest(neonChild.sessionId)!;
        neonHarness.emit(
          HarnessEvent.ApprovalRequested({
            turnId: neonHarness.turns[0]!.turnId,
            requestId: approvalId,
            kind: "command",
            title: "Run rg",
            detail: null,
            options: [],
          })
        );
        yield* waitFor(
          (m) => m.sessions.get(neonChild.sessionId)?.pending.has(approvalId) === true
        );

        const pendingHost = yield* takeSnapshot(
          legacy.client.subscribeHost({ afterSequence: null })
        );

        if (!("sessions" in pendingHost)) throw new Error("expected Host snapshot");
        expect(
          pendingHost.sessions.filter(sessionNeedsYou).map(({ session }) => session.id)
        ).toEqual([neonChild.sessionId]);

        const expectedApproval = {
          id: approvalId,
          sessionId: neonChild.sessionId,
          subagent: { sessionId: neonChild.sessionId, name: neonChild.name },
        };

        const pendingChild = pendingHost.sessions.find(
          ({ session }) => session.id === neonChild.sessionId
        )!;

        expect(pendingChild.pendingApprovals).toMatchObject([expectedApproval]);
        expect(
          pendingHost.sessions.find(({ session }) => session.id === PARENT)?.pendingApprovals
        ).toEqual([]);

        const parentSnap = yield* takeSnapshot(
          legacy.client.subscribeSession({
            sessionId: PARENT,
            afterSequence: null,
            turnLimit: 5,
          })
        );

        expect(parentSnap).toMatchObject({ pendingApprovals: [] });

        const childSnap = yield* takeSnapshot(legacyChildFeed);
        expect(childSnap).toMatchObject({
          session: { id: neonChild.sessionId },
          pendingApprovals: [expectedApproval],
        });
        yield* waitUntil(() => requestedApprovals(legChild).length > 0);
        expect(requestedApprovals(legChild)).toMatchObject([{ request: expectedApproval }]);

        const wrongTarget = yield* Effect.exit(
          owner.dispatch(
            Command.cases.RespondToApproval.make({
              sessionId: PARENT,
              requestId: approvalId,
              decision: ApprovalDecision.cases.Allow.make({ remember: false }),
            })
          )
        );

        expect(Exit.isFailure(wrongTarget)).toBe(true);
        yield* legacy.dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: pendingChild.session.id,
            requestId: pendingChild.pendingApprovals[0]!.id,
            decision: ApprovalDecision.cases.Allow.make({ remember: false }),
          })
        );
        yield* waitUntil(() => neonHarness.responses.length === 1);

        // All three finish while parent's Turn is still live: no steer before Turn boundary.
        completeTurn(fx, fxChild.sessionId, "FX backend check clean.");
        completeTurn(antigravity, neonChild.sessionId, "Antigravity import audit clean.");
        completeTurn(claude, claudeChild.sessionId, "Claude UI layout clean.");
        yield* waitFor(
          (m) =>
            m.sessions.get(fxChild.sessionId)?.turns[0]?.status === "completed" &&
            m.sessions.get(neonChild.sessionId)?.turns[0]?.status === "completed" &&
            m.sessions.get(claudeChild.sessionId)?.turns[0]?.status === "completed"
        );
        expect((yield* store.model).sessions.get(PARENT)?.turns).toHaveLength(1);

        // Parent Turn ends -> all three reports arrive in one folded Turn.
        completeTurn(claude, PARENT, "Waiting for subagent reports.");

        const folded = yield* waitFor((m) =>
          TurnTrigger.guards.SubagentsReported(m.sessions.get(PARENT)?.turns.at(-1)?.trigger)
        );

        const reportTurn = folded.sessions.get(PARENT)!.turns.at(-1)!;
        expect(
          TurnTrigger.guards.SubagentsReported(reportTurn.trigger) ? reportTurn.trigger.reports : []
        ).toHaveLength(3);
        expect(reportTurn.prompt).toContain("FX backend check clean.");
        expect(reportTurn.prompt).toContain("Antigravity import audit clean.");
        expect(reportTurn.prompt).toContain("Claude UI layout clean.");

        yield* waitUntil(() => claude.latest(PARENT)?.turns.length === 2);
        completeTurn(claude, PARENT, "Synthesized all three reports.");
        yield* waitUntil(() =>
          [capHost, capSess, legHost, legSess, navHost, navSess].every((items) =>
            feedEvents(items)
              .filter(DomainEvent.guards.TurnEnded)
              .some(({ turn }) => turn.sessionId === PARENT && turn.index === 1)
          )
        );

        const childReplay = yield* collectReplay(
          legacy.client.subscribeSession({
            sessionId: neonChild.sessionId,
            afterSequence: cursor,
            turnLimit: 5,
          })
        );

        expect(requestedApprovals(childReplay)).toMatchObject([{ request: expectedApproval }]);

        for (const view of [
          [owner, true, capHost, capSess],
          [legacy, false, legHost, legSess],
          [navOnly, false, navHost, navSess],
        ] as const) {
          yield* assertClientViews(view, cursor, harnessSub, childIds, expectedApproval);
        }
      })
    ).pipe(Effect.provide(layer))
  );
}, 30_000);

test("foreground start blocks over MCP HTTP until the child finishes and consumes the report", () => {
  const { layer, boot } = setupDaemon();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { mcp, claude, antigravity, store } = yield* boot;

        const pending = yield* callSubagent(mcp, {
          start: [{ model: NEON_MODEL, prompt: "Check build status", name: "fg-neon" }],
          background: false,
          requestId: "fg-e2e",
        }).pipe(Effect.forkScoped);

        yield* waitUntil(() => antigravity.sessions[0]?.turns.length === 1);
        expect(pending.pollUnsafe()).toBeUndefined();

        completeHarnessTurn(antigravity.sessions[0]!, "Build is green across all packages.");
        const result = yield* Fiber.join(pending);
        expect(result.isError).toBe(false);

        expect(yield* store.subagentReports.pending(PARENT)).toHaveLength(1);
        const harnessOutput = recordForegroundResult(claude.latest(PARENT)!, result);

        expect(harnessOutput).toContain("Finished: fg-neon.");
        expect(harnessOutput).toContain("Build is green across all packages.");
        yield* waitForForegroundReceipt(store, PARENT);

        completeTurn(claude, PARENT, "Done.");
        yield* waitFor((m) => m.sessions.get(PARENT)?.turns[0]?.status === "completed");
        expect(yield* store.subagentReports.pending(PARENT)).toEqual([]);
        expect((yield* store.model).sessions.get(PARENT)?.turns).toHaveLength(1);
      })
    ).pipe(Effect.provide(layer))
  );
}, 30_000);

test("follow-up send wakes a finished Subagent and user messages to it show up in its report", () => {
  const { layer, boot } = setupDaemon();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { owner, mcp, claude, antigravity } = yield* boot;

        const spawned = StartedPayload(
          (yield* callSubagent(mcp, {
            start: [{ model: NEON_MODEL, prompt: "Inspect parser" }],
          })).structuredContent
        ).started[0];

        yield* waitUntil(() => antigravity.latest(spawned.sessionId)?.turns.length === 1);
        completeTurn(antigravity, spawned.sessionId, "Parser looks good.");
        yield* waitFor((m) => m.sessions.get(spawned.sessionId)?.session.state === "dormant");

        // Follow-up send from parent wakes the finished Subagent.
        const followup = yield* callSubagent(mcp, {
          send: { to: spawned.name, message: "Check error recovery too" },
        });

        expect(followup.isError).not.toBe(true);
        expect(toolText(followup)).toContain(`Sent to ${spawned.name}.`);
        yield* waitUntil(
          () =>
            antigravity.latest(spawned.sessionId)?.turns[0]?.prompt === "Check error recovery too"
        );
        completeTurn(antigravity, spawned.sessionId, "Error recovery verified.");
        yield* waitFor((m) => m.sessions.get(spawned.sessionId)?.session.state === "dormant");

        // User directly messages the Subagent over the Daemon RPC.
        const userNote = "Also check empty input handling";
        yield* owner.dispatch(
          Command.cases.SendTurn.make({
            sessionId: spawned.sessionId,
            prompt: userNote,
            attachments: [],
          })
        );
        yield* waitUntil(
          () => antigravity.latest(spawned.sessionId)?.turns[0]?.prompt === userNote
        );
        completeTurn(antigravity, spawned.sessionId, "Empty input returns E-EMPTY.");
        yield* waitFor((m) => m.sessions.get(spawned.sessionId)?.turns.length === 3);
        yield* waitFor(
          (m) => m.sessions.get(spawned.sessionId)?.turns.at(-1)?.status === "completed"
        );

        completeTurn(claude, PARENT, "Waiting for reports.");

        const model = yield* waitFor((m) =>
          TurnTrigger.guards.SubagentsReported(m.sessions.get(PARENT)?.turns.at(-1)?.trigger)
        );

        const prompt = model.sessions.get(PARENT)!.turns.at(-1)!.prompt;
        expect(prompt).toContain("Error recovery verified.");
        expect(prompt).toContain("Empty input returns E-EMPTY.");
        expect(prompt).toContain(`The user sent ${spawned.name}:\n${userNote}`);
        expect(prompt).not.toContain(`The user sent ${spawned.name}:\nCheck error recovery too`);
      })
    ).pipe(Effect.provide(layer))
  );
}, 30_000);

test("interrupting the parent leaves Subagents running, and archiving the parent ends them", () => {
  const { layer, boot } = setupDaemon();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { owner, mcp, fx, antigravity } = yield* boot;

        const spawned = StartedPayload(
          (yield* callSubagent(mcp, {
            start: [
              { model: FX_MODEL, prompt: "Long task A" },
              { model: NEON_MODEL, prompt: "Long task B" },
            ],
          })).structuredContent
        ).started;

        const fxChild = spawned[0];
        const neonChild = spawned[1]!;

        yield* waitUntil(
          () =>
            fx.latest(fxChild.sessionId)?.turns.length === 1 &&
            antigravity.latest(neonChild.sessionId)?.turns.length === 1
        );

        yield* owner.dispatch(Command.cases.Interrupt.make({ sessionId: PARENT }));

        const interrupted = yield* waitFor(
          (m) => m.sessions.get(PARENT)?.turns[0]?.status === "interrupted"
        );

        expect(interrupted.sessions.get(fxChild.sessionId)?.turns[0]?.status).toBe("working");
        expect(interrupted.sessions.get(neonChild.sessionId)?.turns[0]?.status).toBe("working");
        expect(fx.latest(fxChild.sessionId)?.interrupts).toBe(0);
        expect(antigravity.latest(neonChild.sessionId)?.interrupts).toBe(0);

        yield* owner.dispatch(
          Command.cases.ArchiveSession.make({ sessionId: PARENT, deleteMergedBranch: false })
        );
        yield* waitFor(
          (m) =>
            m.sessions.get(fxChild.sessionId)?.turns[0]?.status === "interrupted" &&
            m.sessions.get(neonChild.sessionId)?.turns[0]?.status === "interrupted"
        );
        expect(fx.latest(fxChild.sessionId)?.interrupts).toBe(1);
        expect(antigravity.latest(neonChild.sessionId)?.interrupts).toBe(1);

        const rejected = yield* Effect.flip(
          owner.dispatch(
            Command.cases.SendTurn.make({
              sessionId: neonChild.sessionId,
              prompt: "Should not wake",
              attachments: [],
            })
          )
        );

        expect(rejected instanceof CommandRejected && rejected.reason).toContain(
          "parent was archived"
        );
      })
    ).pipe(Effect.provide(layer))
  );
}, 30_000);

test("refuses an unknown model with its code and Fix line without starting a Subagent", () => {
  const { layer, boot } = setupDaemon();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { mcp, store } = yield* boot;

        const unknownModel = yield* callSubagent(mcp, {
          start: [{ model: "gemini-99-unknown", prompt: "Inspect" }],
        });

        expect(unknownModel.isError).toBe(true);
        expect(toolText(unknownModel)).toContain("E-SUBAGENT-MODEL");
        expect(toolText(unknownModel)).toContain(NEON_MODEL);
        expect(toolText(unknownModel)).toContain("Fix:");

        const unknownFamily = yield* callSubagent(mcp, {
          start: [{ model: "mystery-model-x", prompt: "Inspect" }],
        });

        expect(unknownFamily.isError).toBe(true);
        expect(toolText(unknownFamily)).toContain("E-SUBAGENT-NO-PREFERENCE");
        expect(toolText(unknownFamily)).toContain("Fix:");

        expect((yield* store.model).sessions.size).toBe(1);
      })
    ).pipe(Effect.provide(layer))
  );
}, 30_000);
