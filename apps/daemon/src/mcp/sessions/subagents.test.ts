import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  ApprovalDecision,
  Command,
  CommandRejected,
  ConstellationId,
  DomainEvent,
  HarnessAvailability,
  HostHarnesses,
  Model,
  PlanLimit,
  SessionId,
  SessionPlacement,
  TurnItem,
  TurnTrigger,
  type HarnessStatus,
  type PermissionMode,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, Fiber, Layer, Option, Result, Schema, Stream } from "effect";
import { ConstellationHarness } from "../../constellation/composition/attachments.ts";
import { attachmentProvider } from "../../constellation/composition/provider.ts";
import { ConstellationOwner } from "../../constellation/runtime.ts";
import { TransferStorage } from "../../constellation/transfers/storage.ts";
import { HOST } from "../../engine/constellation.testing.ts";
import { Engine } from "../../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "../../engine/testing.ts";
import { Availability } from "../../harness/availability/Availability.ts";
import { HarnessModelLists } from "../../harness/HarnessRpcs.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { HarnessRegistry, ServiceError } from "../../services.ts";
import { hostSettings } from "../../settings/index.ts";
import { SUBAGENT_HARNESSES_KEY } from "../../subagents/spawn/preferences.ts";
import { SubagentSettingsPath } from "../../subagents/spawn/routing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { workingTurn } from "../../store/model.ts";
import { UsageIndex } from "../../usage/service.ts";
import { VisualsSettingsStore } from "../../visuals/index.ts";
import { McpBinding } from "../binding.ts";
import { mcpHttp } from "../http.ts";
import { fakeCommands } from "../testing.ts";
import { McpTokens } from "../tokens.ts";

const parent = SessionId.make("parent-session");

const sol = "gpt-6.2-sol";

const neon = "gemini-4-neon";

const task = { model: neon, prompt: "Trace the build" };

const started = Schema.decodeUnknownSync(
  Schema.Struct({
    started: Schema.NonEmptyArray(Schema.Struct({ name: Schema.String, sessionId: SessionId })),
  })
);

const text = (result: Awaited<ReturnType<Client["callTool"]>>) => JSON.stringify(result.content);

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ command, commandId: cid(), deviceLabel: "test" })
  );

const driver = (
  kind: "fx" | "antigravity" | "codex",
  model: string,
  name: string,
  refusedModes: Partial<Record<PermissionMode, string>> = {}
) => {
  const fake = makeFakeDriver(kind, {
    refusedModes,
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
          efforts: ["high"],
          defaultEffort: null,
        }),
      ]),
    },
  };
};

const connect = (url: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const client = new Client({ name: "subagent-test", version: "1" });

      // SAFETY: SDK Transport differs from StreamableHTTPClientTransport only in optional sessionId.
      await client.connect(new StreamableHTTPClientTransport(new URL(url)) as Transport);

      return client;
    }),
    (client) => Effect.promise(() => client.close())
  );

const call = (client: Client, args: typeof Schema.JsonObject.Type, name = "subagent") =>
  Effect.promise(() => client.callTool({ name, arguments: args }));

const setup = (
  options: {
    readonly mode?: PermissionMode;
    readonly antigravity?: HarnessStatus;
    readonly antigravityRefusedModes?: Partial<Record<PermissionMode, string>>;
    readonly worktree?: boolean;
    readonly limits?: ReadonlyArray<PlanLimit>;
    readonly preferences?: typeof Schema.JsonObject.Type;
  } = {}
) => {
  const fx = driver("fx", sol, "GPT 6.2 Sol");
  const antigravity = driver("antigravity", neon, "Gemini 4 Neon", options.antigravityRefusedModes);
  const codex = driver("codex", sol, "GPT 6.2 Sol");
  const drivers = [fx, antigravity, codex];
  const root = tempDir();
  const settingsPath = join(root, "host-settings.json");

  if (options.preferences !== undefined)
    hostSettings(settingsPath).set(SUBAGENT_HARNESSES_KEY, options.preferences);

  const engine = engineLayer({
    filename: join(root, "state.sqlite"),
    fakes: makeFakes(),
    drivers,
  }).pipe(Layer.provideMerge(ConstellationHarness.layer));

  const composition = attachmentProvider.pipe(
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
          planLimits: Effect.succeed(options.limits ?? []),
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
                      status:
                        driver.kind === "antigravity" ? (options.antigravity ?? "ready") : "ready",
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

  const start = Effect.gen(function* () {
    const { commands } = fakeCommands();

    const { origin } = yield* mcpHttp(commands, 0, undefined, () => ({
      model: null,
      effort: null,
      permissionMode: "full-access",
    }));

    yield* (yield* ConstellationHarness).install(origin, commands);
    const repo = fakeRepo();
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    const model = yield* (yield* EventStore).model;
    const workspace = [...model.workspaces.values()][0]!;
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId: parent,
        workspaceId: workspace.id,
        harness: "fx",
        placement:
          options.worktree === true
            ? SessionPlacement.cases.NewWorktree.make({ branch: "parent-branch", baseRef: null })
            : SessionPlacement.cases.InPlace.make({}),
        permissionMode: options.mode ?? "supervised",
        model: sol,
        effort: null,
        prompt: "Delegate the task",
        attachments: [],
      })
    );
    yield* waitUntil(() => fx.latest(parent)?.turns.length === 1);
    const endpoint = fx.latest(parent)?.options.constellations?.[0]?.url;

    if (endpoint === undefined) return yield* Effect.die("Parent did not receive the Polaris MCP");
    const client = yield* connect(endpoint);

    return { origin, client, workspace, fx, antigravity, codex };
  });

  return { composition, start };
};

const plain = (sessionId: SessionId, workspaceId: WorkspaceId) =>
  McpBinding.cases.Plain.make({
    sessionId,
    workspaceId,
    constellationId: ConstellationId.make("stale"),
  });

test("MCP fans out without a Grant or Starter payment, caps permissions, shares the checkout and retries once", () => {
  const { composition, start } = setup({ worktree: true });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity, workspace } = yield* start;
        const engine = yield* Engine;
        yield* engine.setSessionStartLimit(parent, 1);
        const independent = SessionId.make("independent-session");
        yield* engine.dispatch({
          commandId: cid(),
          deviceLabel: "test",
          agentSessionId: parent,
          agentAuthorized: true,
          command: Command.cases.StartSession.make({
            sessionId: independent,
            workspaceId: workspace.id,
            harness: "fx",
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: sol,
            effort: null,
            prompt: "Independent work",
            attachments: [],
          }),
        });
        const startArgs = { start: [task, { ...task, worktree: true }], requestId: "delegate" };
        const first = started((yield* call(client, startArgs)).structuredContent).started;
        expect(first.map(({ name }) => name)).toEqual(["neon", "neon-2"]);
        expect(started((yield* call(client, startArgs)).structuredContent).started).toEqual(first);
        const [one, two] = first;
        const secondId = two!.sessionId;
        yield* waitUntil(
          () =>
            antigravity.latest(one.sessionId)?.turns.length === 1 &&
            antigravity.latest(secondId)?.turns.length === 1
        );
        const model = yield* (yield* EventStore).model;
        const own = model.sessions.get(parent);
        expect(model.sessions.get(one.sessionId)?.session).toMatchObject({
          subagent: { name: "neon", parentSessionId: parent, parentTurnId: workingTurn(own!)?.id },
          cwd: own?.session.cwd,
          worktreeId: own?.session.worktreeId,
          permissionMode: "supervised",
          model: neon,
          harness: "antigravity",
          parentSessionId: null,
        });
        expect(antigravity.latest(one.sessionId)?.options.permissionMode).toBe("supervised");
        expect(model.sessions.get(secondId)?.session.cwd).not.toBe(own?.session.cwd);
        expect(own?.pending.size).toBe(0);
        expect(model.sessions.size).toBe(4);
        const sessions = yield* call(client, { scope: "host" }, "sessions");
        expect(text(sessions)).not.toContain(one.sessionId);
        const snapshot = yield* engine.subscribeHost(null).pipe(Stream.runHead);
        expect(Option.getOrThrow(snapshot)).toMatchObject({
          sessions: [{ session: { id: parent } }, { session: { id: independent } }],
        });
      })
    ).pipe(Effect.provide(composition))
  );
});

test("foreground MCP waits without holding the spawn lock and replays the same reply on retry", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const args = {
          start: [{ ...task, name: "foreground" }],
          background: false,
          requestId: "foreground-call",
        };

        const inFlight = yield* call(client, args).pipe(Effect.forkScoped);

        yield* waitUntil(() => antigravity.sessions[0]?.turns.length === 1);
        const harness = antigravity.sessions[0]!;
        const turnId = harness.turns[0]!.turnId;
        expect(inFlight.pollUnsafe()).toBeUndefined();

        const parallel = yield* call(client, { start: [{ ...task, name: "parallel" }] });
        expect(text(parallel)).toContain("Started: parallel.");
        expect(inFlight.pollUnsafe()).toBeUndefined();
        harness.emit(
          HarnessEvent.ItemCompleted({
            turnId,
            item: TurnItem.cases.AssistantMessage.make({ id: "reply", text: "Foreground result" }),
          }),
          HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })
        );
        const result = yield* Fiber.join(inFlight);
        expect(result.isError).toBe(false);
        expect(text(result)).toContain("Finished: foreground.");
        expect(text(result)).toContain("Foreground result");
        const retried = yield* call(client, args);
        expect(text(retried)).toBe(text(result));
        expect(started(retried.structuredContent)).toEqual(started(result.structuredContent));
        const store = yield* EventStore;
        expect(yield* store.subagentReports.pending(parent)).toEqual([]);
        expect((yield* store.model).sessions.size).toBe(3);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("queued parent sends are not attributed to the user in the child's next report", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity, fx } = yield* start;

        const { name, sessionId } = started(
          (yield* call(client, { start: [task] })).structuredContent
        ).started[0];

        yield* waitUntil(() => antigravity.latest(sessionId)?.turns.length === 1);
        const original = antigravity.latest(sessionId)!;
        const fromParent = "Follow up from the parent agent";
        const fromUser = "Follow up from the user";

        const send = yield* call(client, { send: { to: name, message: fromParent } });
        expect(text(send)).toContain(`Queued a message for ${name}`);
        original.emit(
          HarnessEvent.TurnEnded({
            turnId: original.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitUntil(() => antigravity.latest(sessionId)?.turns.at(-1)?.prompt === fromParent);
        const controlled = antigravity.latest(sessionId)!;
        controlled.emit(
          HarnessEvent.TurnEnded({
            turnId: controlled.turns.at(-1)!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor(
          (model) => model.sessions.get(sessionId)?.session.state === "dormant",
          2000,
          "Polaris Subagent dormant"
        );
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId, prompt: fromUser, attachments: [] })
        );
        yield* waitUntil(() => antigravity.latest(sessionId)?.turns.at(-1)?.prompt === fromUser);
        const guided = antigravity.latest(sessionId)!;
        guided.emit(
          HarnessEvent.TurnEnded({
            turnId: guided.turns.at(-1)!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor(
          (model) => model.sessions.get(sessionId)?.turns.at(-1)?.status === "completed"
        );

        const parentHarness = fx.latest(parent)!;
        parentHarness.emit(
          HarnessEvent.TurnEnded({
            turnId: parentHarness.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );

        const model = yield* waitFor((model) =>
          TurnTrigger.guards.SubagentsReported(model.sessions.get(parent)?.turns.at(-1)?.trigger)
        );

        const report = model.sessions.get(parent)?.turns.at(-1)?.prompt;
        expect(report).toContain(`The user sent ${name}:\n${fromUser}`);
        expect(report).not.toContain(fromParent);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("the child's real MCP still has session tools, but no subagent or Constellation; a stale token cannot spawn", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, origin, workspace, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* waitUntil(() => antigravity.latest(sessionId)?.turns.length === 1);
        const endpoint = antigravity.latest(sessionId)?.options.constellations?.[0]?.url;
        const child = yield* connect(endpoint!);

        const tools = (yield* Effect.promise(() => child.listTools())).tools.map(
          ({ name }) => name
        );

        expect(tools).toContain("read_history");
        expect(tools).not.toContain("subagent");
        expect(tools).not.toContain("plan");
        expect(text(yield* call(child, { start: [task] }))).toContain("E-SUBAGENT-DEPTH");
        const token = yield* (yield* McpTokens).issue(plain(sessionId, workspace.id));
        const stale = yield* connect(`${origin}/mcp/${token}`);
        expect(text(yield* call(stale, { start: [task] }))).toContain("E-SUBAGENT-DEPTH");
        expect((yield* (yield* EventStore).model).sessions.size).toBe(2);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("ordinary session_control still asks for a start Grant over MCP HTTP", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client } = yield* start;

        const inFlight = yield* call(
          client,
          { verb: "start", harness: "fx", model: sol, prompt: "Independent session" },
          "session_control"
        ).pipe(Effect.forkScoped);

        const model = yield* waitFor(
          (model) => (model.sessions.get(parent)?.pending.size ?? 0) > 0
        );

        const pending = [...model.sessions.get(parent)!.pending.values()][0]!;
        expect(pending).toMatchObject({ kind: "grant" });
        expect(model.sessions.size).toBe(1);
        yield* dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: parent,
            requestId: pending.id,
            decision: ApprovalDecision.cases.Deny.make({ reason: null }),
          })
        );
        expect((yield* Fiber.join(inFlight)).isError).toBe(true);
        expect((yield* (yield* EventStore).model).sessions.size).toBe(1);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("busy sends queue once, a finished Subagent wakes on send, and MCP stop ends its current Turn", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* waitUntil(() => antigravity.latest(sessionId)?.turns.length === 1);
        const harness = antigravity.latest(sessionId)!;

        const send = {
          send: { to: "neon", message: "Check the tests too" },
          requestId: "additional",
        };

        expect(text(yield* call(client, send))).toContain("Queued a message for neon");
        yield* call(client, send);
        expect(harness.turns.map(({ prompt }) => prompt)).toEqual([task.prompt]);
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: harness.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitUntil(() => harness.turns.length === 2);
        expect(harness.turns[1]?.prompt).toBe(send.send.message);
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: harness.turns[1]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor((model) => model.sessions.get(sessionId)?.session.state === "dormant");
        expect(
          text(yield* call(client, { send: { to: "neon", message: "Wake up again" } }))
        ).toContain("Sent to neon");
        yield* waitUntil(() => antigravity.latest(sessionId)?.turns[0]?.prompt === "Wake up again");
        expect(text(yield* call(client, { stop: { to: "neon" } }))).toContain("Stopping neon");

        const model = yield* waitFor(
          (m) => m.sessions.get(sessionId)?.turns.at(-1)?.status === "interrupted"
        );

        expect(model.sessions.get(sessionId)?.turns.map(({ status }) => status)).toEqual([
          "completed",
          "completed",
          "interrupted",
        ]);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("interrupting the parent's Turn leaves the child running; archiving the parent stops it and clears its queue", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity, workspace } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* waitUntil(() => antigravity.latest(sessionId)?.turns.length === 1);
        yield* call(client, { send: { to: "neon", message: "Queued work" } });
        yield* dispatch(Command.cases.Interrupt.make({ sessionId: parent }));

        const model = yield* waitFor(
          (m) => m.sessions.get(parent)?.turns.at(-1)?.status === "interrupted"
        );

        expect(model.sessions.get(sessionId)?.turns.at(-1)?.status).toBe("working");
        expect(antigravity.latest(sessionId)?.interrupts).toBe(0);
        yield* dispatch(
          Command.cases.ArchiveSession.make({ sessionId: parent, deleteMergedBranch: false })
        );
        yield* waitFor((m) => m.sessions.get(sessionId)?.turns.at(-1)?.status === "interrupted");
        expect(antigravity.latest(sessionId)?.interrupts).toBe(1);

        const result = yield* Effect.result(
          dispatch(
            Command.cases.SendTurn.make({ sessionId, prompt: "Don't wake", attachments: [] })
          )
        );

        expect(Result.getFailure(result)).toEqual(
          Option.some(
            expect.objectContaining({
              reason: "The Polaris Subagent's parent was archived.",
            })
          )
        );
        yield* dispatch(Command.cases.RemoveWorkspace.make({ workspaceId: workspace.id }));

        const removed = yield* (yield* EventStore).model;
        expect(removed.sessions.has(sessionId)).toBe(false);
      })
    ).pipe(Effect.provide(composition))
  );
});

const setMode = (sessionId: SessionId, permissionMode: PermissionMode) =>
  dispatch(Command.cases.SetPermissionMode.make({ sessionId, permissionMode }));

test("tightening atomically caps a working Subagent and its next send runs at the lower mode", () => {
  const { composition, start } = setup({ mode: "full-access" });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* waitUntil(() => antigravity.latest(sessionId)?.turns.length === 1);
        const running = antigravity.latest(sessionId)!;
        expect(running.options.permissionMode).toBe("full-access");

        const store = yield* EventStore;
        const before = (yield* store.model).sequence;
        const { sequence } = yield* setMode(parent, "supervised");

        if (sequence === null) return yield* Effect.die("Mode change did not commit");

        const events = yield* store.readEvents({ after: before, upTo: sequence, sessionId: null });

        const changes = events.filter(({ event }) =>
          DomainEvent.guards.SessionPermissionModeChanged(event)
        );

        expect(changes.map(({ event }) => event)).toEqual([
          DomainEvent.cases.SessionPermissionModeChanged.make({
            sessionId,
            permissionMode: "supervised",
          }),
          DomainEvent.cases.SessionPermissionModeChanged.make({
            sessionId: parent,
            permissionMode: "supervised",
          }),
        ]);
        expect(new Set(changes.map(({ commandId }) => commandId)).size).toBe(1);
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");
        expect(running.interrupts).toBe(1);

        const refused = yield* Effect.flip(setMode(sessionId, "auto"));
        expect(refused instanceof CommandRejected && refused.reason).toContain(
          "above its parent's permission mode"
        );
        yield* setMode(parent, "full-access");
        expect((yield* store.model).sessions.get(sessionId)?.session.permissionMode).toBe(
          "supervised"
        );
        expect(
          text(yield* call(client, { send: { to: "neon", message: "Review the result" } }))
        ).toContain("Sent to neon");
        yield* waitUntil(
          () => antigravity.latest(sessionId)?.turns[0]?.prompt === "Review the result"
        );
        expect(antigravity.latest(sessionId)?.options.permissionMode).toBe("supervised");
      })
    ).pipe(Effect.provide(composition))
  );
});

test("parent and user sends refuse a dormant Subagent with a stale permission mode", () => {
  const { composition, start } = setup();

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* waitUntil(() => antigravity.latest(sessionId)?.turns.length === 1);
        const running = antigravity.latest(sessionId)!;
        running.emit(
          HarnessEvent.TurnEnded({
            turnId: running.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");

        // A journal written before permission changes cascaded.
        const store = yield* EventStore;
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionPermissionModeChanged.make({
                sessionId,
                permissionMode: "full-access",
              }),
            ]),
        });
        expect(
          text(yield* call(client, { send: { to: "neon", message: "Check the output" } }))
        ).toContain("above its parent's permission mode");

        const result = yield* Effect.result(
          dispatch(
            Command.cases.SendTurn.make({
              sessionId,
              prompt: "Check the output",
              attachments: [],
            })
          )
        );

        const refusal = Option.getOrUndefined(Result.getFailure(result));
        expect(refusal instanceof CommandRejected && refusal.reason).toContain(
          "above its parent's permission mode"
        );
        expect((yield* store.model).sessions.get(sessionId)?.session.turnCount).toBe(1);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("a Subagent whose Harness cannot enforce the cap stops and cannot run again in that mode", () => {
  const refusal = "This Harness does not support plan";

  const { composition, start } = setup({
    mode: "full-access",
    antigravityRefusedModes: { plan: refusal },
  });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* waitUntil(() => antigravity.latest(sessionId)?.turns.length === 1);
        const running = antigravity.latest(sessionId)!;

        yield* setMode(parent, "plan");
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");
        expect(running.interrupts).toBe(1);
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId, prompt: "Review the result", attachments: [] })
        );
        const failed = yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "failed");
        expect(failed.sessions.get(sessionId)?.session.permissionMode).toBe("plan");
        expect(failed.sessions.get(sessionId)?.turns.at(-1)?.status).toBe("failed");
        expect(antigravity.sessions).toEqual([running]);
        expect(running.turns.map(({ prompt }) => prompt)).toEqual([task.prompt]);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("an archived Subagent is capped upon unarchiving, before it can start a Turn", () => {
  const { composition, start } = setup({ mode: "full-access" });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity } = yield* start;

        const { sessionId } = started((yield* call(client, { start: [task] })).structuredContent)
          .started[0];

        yield* waitUntil(() => antigravity.latest(sessionId)?.turns.length === 1);
        const running = antigravity.latest(sessionId)!;
        running.emit(
          HarnessEvent.TurnEnded({
            turnId: running.turns[0]!.turnId,
            status: "completed",
            error: null,
          })
        );
        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "dormant");
        yield* dispatch(
          Command.cases.ArchiveSession.make({ sessionId, deleteMergedBranch: false })
        );
        yield* setMode(parent, "supervised");
        const store = yield* EventStore;
        expect((yield* store.model).sessions.get(sessionId)?.session.permissionMode).toBe(
          "full-access"
        );
        yield* dispatch(Command.cases.UnarchiveSession.make({ sessionId }));
        expect((yield* store.model).sessions.get(sessionId)?.session).toMatchObject({
          permissionMode: "supervised",
          state: "dormant",
        });
      })
    ).pipe(Effect.provide(composition))
  );
});

test("an exhausted preferred Harness is refused, rather than rerouted to another Harness offering the same model", () => {
  const { composition, start } = setup({
    preferences: { gpt: "codex" },
    limits: [
      PlanLimit.make({
        provider: "codex",
        harness: "codex",
        account: null,
        source: "harness",
        kind: "weekly",
        scope: null,
        windowMinutes: 10_080,
        status: "reached",
        usedPercent: 100,
        plan: null,
        observedAt: new Date().toISOString(),
        resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    ],
  });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, fx } = yield* start;
        const entry = { model: sol, prompt: "Use Host preference" };
        const denied = yield* call(client, { start: [entry] });

        expect(denied.isError).toBe(true);
        expect(text(denied)).toContain(
          "E-SUBAGENT-QUOTA: Entry 1: codex has reached its usage limit"
        );
        expect(text(denied)).toContain("Fix: Wait for the limit to reset");
        expect((yield* (yield* EventStore).model).sessions.size).toBe(1);

        const result = yield* call(client, { start: [{ ...entry, harness: "fx" }] });
        const { sessionId } = started(result.structuredContent).started[0];

        yield* waitUntil(() => fx.latest(sessionId)?.turns[0]?.prompt === entry.prompt);
      })
    ).pipe(Effect.provide(composition))
  );
});

test("an unavailable preferred Harness is refused with a fix; an explicit override is used instead", () => {
  const { composition, start } = setup({ antigravity: "needs-sign-in" });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client, antigravity, codex } = yield* start;
        const result = yield* call(client, { start: [task, { ...task, harness: "unregistered" }] });
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("E-SUBAGENT-SIGNED-OUT");
        expect(text(result)).toContain("E-SUBAGENT-HARNESS");
        expect(text(result)).toContain("Fix: Ask the user to sign in");
        expect((yield* (yield* EventStore).model).sessions.size).toBe(1);

        const reply = yield* call(client, {
          start: [{ model: sol, harness: "codex", prompt: "Explicit choice" }],
        });

        const { sessionId } = started(reply.structuredContent).started[0];
        yield* waitUntil(() => codex.latest(sessionId)?.turns.length === 1);
        expect(codex.latest(sessionId)?.turns[0]?.prompt).toBe("Explicit choice");
        expect(antigravity.latest(sessionId)).toBeUndefined();
      })
    ).pipe(Effect.provide(composition))
  );
});
