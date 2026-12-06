import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  Command,
  CommandId,
  Constellation,
  ConstellationId,
  ConstellationRejected,
  ConstellationRelayReceipt,
  RemoteWorkerAssignment,
  DomainEvent,
  HostId,
  HostResourcesSnapshot,
  PlanOperation,
  PreparedWorktree,
  RemotePlacementRequest,
  RemotePlacementResponse,
  SessionId,
  TurnId,
  WorkerPlacement,
  Workspace,
  type PermissionMode,
} from "@polaris/protocol";
import { Effect, Exit, Fiber, Latch, Layer, Option, Schema, Scope, Stream, Struct } from "effect";
import { ConstellationHarness } from "../../constellation/composition/attachments.ts";
import { constellationServices } from "../../constellation/composition/index.ts";
import { session as fixtureSession } from "../../constellation/delivery/testing.ts";
import { ConstellationLiveness } from "../../constellation/liveness.ts";
import { fxWorkerModeFinding } from "../../constellation/permissionCeiling.ts";
import { ConstellationOwner } from "../../constellation/runtime.ts";
import { Constellations } from "../../constellation/service.ts";
import {
  constellationGitLayer,
  ConstellationOutbox,
  RemoteAssignments,
  TransferStorage,
  RemotePlacements,
  RemoteWorkers,
} from "../../constellation/transfers/index.ts";
import { C, CID, HOST, LEAD, WS, task } from "../../engine/constellation.testing.ts";
import { Engine, EngineConfig } from "../../engine/Engine.ts";
import {
  completesTurns,
  fakeServices,
  makeFakeDriver,
  makeFakes,
  pendingReviewCheckoutGit,
  waitFor,
  waitUntil,
} from "../../engine/testing.ts";
import { gitText } from "../../git/git.ts";
import { makeRepo } from "../../git/testing.ts";
import { HostResources } from "../../resources/index.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/model.ts";
import { polarisInstructions } from "../../constellation/skills/preamble.ts";
import type { McpBinding } from "../../mcp/binding.ts";
import { mcpHttp } from "../../mcp/http.ts";
import { WORKER_TOOL_NAMES, fakeCommands, workerBinding } from "../../mcp/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { attachConstellation, type ConstellationAttachment } from "../constellation/attachment.ts";
import type { HarnessSession } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { COPILOT, FX } from "./harnesses.ts";
import type { Scenario } from "./testing/fakeAgent.ts";
import { collect, fakeBinary, type Received } from "./testing/harness.ts";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A real loopback MCP endpoint whose Constellation commands are recorded. */
const endpoint = async () => {
  const root = newTempDir("polaris-acp-mcp-", { short: true });
  const scope = Effect.runSync(Scope.make());
  const fake = fakeCommands();
  const tokens = McpTokens.layer(join(root, "tokens.sqlite"));
  const context = await Effect.runPromise(Layer.buildWithScope(tokens, scope));

  const provide = <A, E>(effect: Effect.Effect<A, E, McpTokens | Scope.Scope>) =>
    Effect.runPromise(effect.pipe(Effect.provide(context), Scope.provide(scope)));

  const { origin } = await provide(mcpHttp(fake.commands));

  cleanups.push(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    removeTempDir(root);
  });

  return {
    calls: fake.calls,
    attach: (binding: McpBinding) => provide(attachConstellation(binding, origin, fake.commands)),
  };
};

const open = async (
  scenario: Scenario,
  attachment: ConstellationAttachment,
  resumeCursor: string | null = null
) => {
  const fake = fakeBinary(scenario);
  const scope = Effect.runSync(Scope.make());
  const sessionScope = Effect.runSync(Scope.make());
  const bridgeDir = join(fake.dir, "bridge");

  cleanups.push(async () => {
    await Effect.runPromise(Scope.close(sessionScope, Exit.void));
    await Effect.runPromise(Scope.close(scope, Exit.void));
    fake.remove();
  });

  const driver = await Effect.runPromise(
    Scope.provide(
      makeAcpDriver({
        harness: COPILOT,
        binaryPath: () => fake.binary,
        listCwd: fake.dir,
        bridgeDir,
      }),
      scope
    )
  );

  const session = await Effect.runPromise(
    Scope.provide(
      driver.open({
        sessionId: attachment.sessionId,
        cwd: fake.dir,
        permissionMode: "supervised",
        model: null,
        effort: null,
        resumeCursor,
        constellations: [attachment],
      }),
      sessionScope
    )
  );

  return {
    fake,
    session,
    bridgeDir,
    close: () => Effect.runPromise(Scope.close(sessionScope, Exit.void)),
  };
};

/** What the fake agent's `mcp` step logged: its `tools/list` and `tools/call` answers. */
const decodeOutcome = Schema.decodeUnknownSync(
  Schema.Struct({
    list: Schema.Struct({
      result: Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
    }),
    call: Schema.Struct({
      result: Schema.Struct({ content: Schema.Array(Schema.Struct({ text: Schema.String })) }),
    }),
  })
);

/** The spawn spec an agent is handed for a stdio MCP server. */
const decodeEntries = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      name: Schema.String,
      command: Schema.String,
      args: Schema.Array(Schema.String),
      env: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
    })
  )
);

const sent = (received: ReadonlyArray<Received>, method: string) =>
  received.find((message) => message.method === method)?.params;

const tokenOf = (attachment: ConstellationAttachment) =>
  new URL(attachment.url).pathname.split("/").at(-1) ?? "";

const firstTurn = async (session: HarnessSession) => {
  const collected = collect(session);
  await Effect.runPromise(
    session.sendTurn({
      turnId: TurnId.make("t-1"),
      prompt: "Do the assignment",
      attachments: [],
      model: null,
      effort: null,
    })
  );
  await collected.waitFor("TurnEnded");
};

test("a stdio-only agent gets a worker's tools through the bridge: the spawn spec names a private file, never the token, and progress reaches the Constellation", async () => {
  const mcp = await endpoint();
  const attachment = await mcp.attach(workerBinding);

  // No `mcpCapabilities`: stdio is all the agent takes.
  const { fake, session, bridgeDir, close } = await open(
    { prompts: [{ steps: [{ mcp: { tool: "progress", arguments: { note: "Checks passed" } } }] }] },
    attachment
  );

  await firstTurn(session);

  const raw = sent(fake.received(), "session/new")?.mcpServers;
  const [entry, ...others] = decodeEntries(raw);
  const file = entry?.args.at(-1) ?? "";

  expect(others).toEqual([]);
  expect(entry).toMatchObject({ name: "polaris", env: [] });
  expect(entry?.args.slice(-2)).toEqual(["mcp-bridge", file]);
  expect(dirname(file)).toBe(bridgeDir);
  expect(JSON.stringify(raw)).not.toContain(tokenOf(attachment));
  expect(JSON.stringify(raw)).not.toContain("127.0.0.1");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ url: attachment.url });

  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);

  expect(sent(fake.received(), "session/prompt")?.prompt).toEqual([
    { type: "text", text: polarisInstructions({ constellations: [attachment] }) },
    { type: "text", text: "Do the assignment" },
  ]);

  const outcome = decodeOutcome(sent(fake.received(), "fake/mcp"));
  expect(outcome.list.result.tools.map((tool) => tool.name)).toEqual(WORKER_TOOL_NAMES);
  expect(outcome.call.result.content[0]?.text).toStartWith("Progress recorded.");
  expect(mcp.calls).toHaveLength(1);
  expect(mcp.calls[0]?.command).toMatchObject({
    constellationId: workerBinding.constellationId,
    attemptId: workerBinding.attemptId,
  });

  await close();
  expect(existsSync(file)).toBe(false);
});

test("a resumed worker gets its bridge entry again, on a file holding its URL", async () => {
  const mcp = await endpoint();
  const attachment = await mcp.attach(workerBinding);

  const { fake } = await open(
    { initialize: { protocolVersion: 1, agentCapabilities: { loadSession: true } } },
    attachment,
    "earlier"
  );

  const resumed = sent(fake.received(), "session/load");
  const [entry] = decodeEntries(resumed?.mcpServers);

  expect(resumed?.sessionId).toBe("earlier");
  expect(entry?.name).toBe("polaris");
  expect(JSON.parse(readFileSync(entry?.args.at(-1) ?? "", "utf8"))).toEqual({
    url: attachment.url,
  });
});

const workerWorld = async (
  mode: PermissionMode,
  script: (head: string) => Scenario,
  acquireWorker: HostResources["Service"]["acquireWorker"] = () => Effect.void
) => {
  const repo = await makeRepo();
  cleanups.push(async () => {
    removeTempDir(`${repo}.worktrees`);
    removeTempDir(repo);
  });
  const head = await gitText(repo, ["rev-parse", "HEAD"]);
  const fake = fakeBinary(script(head));
  cleanups.push(async () => fake.remove());

  const store = EventStore.layerSqlite(join(fake.dir, "state.sqlite"));

  const drivers = Layer.unwrap(
    Effect.gen(function* () {
      const driver = yield* makeAcpDriver({
        harness: FX,
        binaryPath: () => fake.binary,
        bridgeDir: join(fake.dir, "bridge"),
      });

      return fakeServices(
        makeFakes(),
        [
          makeFakeDriver("codex", { onTurn: completesTurns() }),
          { ...makeFakeDriver("fx"), driver },
        ],
        join(fake.dir, "suggested-replies.json")
      );
    })
  );

  const base = Layer.mergeAll(
    drivers,
    constellationGitLayer(join(fake.dir, "transfers.sqlite")),
    ConstellationHarness.layer,
    McpTokens.layer(join(fake.dir, "mcp.sqlite")),
    ConstellationLiveness.layer,
    Layer.succeed(ConstellationOwner)(HOST),
    Layer.succeed(HostResources)({
      get: Effect.succeed(
        HostResourcesSnapshot.make({
          resources: [],
          resourceLeases: [],
          waiting: [],
          overdueLeaseIds: [],
          workerCap: { cap: 1, default: 1, working: 0, waiting: 0 },
        })
      ),
      declare: () => Effect.die("unused"),
      remove: () => Effect.die("unused"),
      release: () => Effect.die("unused"),
      setWorkerCap: () => Effect.die("unused"),
      acquire: () => Effect.die("unused"),
      acquireWorker,
    }),
    pendingReviewCheckoutGit,
    Layer.succeed(EngineConfig)({ idleTimeout: "1 hour", checkpointSweepInterval: null })
  ).pipe(Layer.provideMerge(store));

  const layer = constellationServices.pipe(
    Layer.provideMerge(Engine.layer.pipe(Layer.provideMerge(base)))
  );

  const seed = Effect.gen(function* () {
    const store = yield* EventStore;
    const at = new Date().toISOString();
    yield* store.commit({
      commandId: CommandId.make("seed"),
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: Workspace.make({
              id: WS,
              path: repo,
              name: "example",
              isGitRepo: true,
              worktreeRoot: `${repo}.worktrees`,
              hidden: false,
              registeredAt: at,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: patchSession(fixtureSession(LEAD), { cwd: repo, permissionMode: mode }),
          }),
        ]),
    });
    yield* (yield* Constellations).command(
      { kind: "user" },
      CommandId.make("plan"),
      C.Plan.make({
        constellationId: CID,
        start: { workspaceId: WS, name: "Build", leadSessionId: LEAD },
        operations: [PlanOperation.cases.Add.make({ task: task() })],
      })
    );
  });

  return { layer, seed, fake, head, repo };
};

const dispatchFx = Effect.fnUntraced(function* (hostId: HostId = HOST) {
  const graphs = yield* Constellations;

  return yield* graphs.command(
    { kind: "session", sessionId: LEAD },
    CommandId.make(hostId === HOST ? "dispatch-fx" : "dispatch-fx-remote"),
    C.Dispatch.make({
      constellationId: CID,
      tasks: [
        {
          taskId: task().id,
          worker: WorkerPlacement.cases.New.make({ hostId, selection: { harness: "fx" } }),
        },
      ],
    })
  );
});

test.each([
  { lead: "supervised", worker: "supervised", argvMode: "ask" },
  { lead: "auto", worker: "auto", argvMode: "auto" },
  { lead: "full-access", worker: "full-access", argvMode: "full-access" },
  { lead: "plan", worker: "supervised", argvMode: "ask" },
] as const)(
  "an fx Worker gets the Worker catalog and claims its Attempt under $lead",
  async ({ lead, worker, argvMode }) => {
    const { layer, seed, fake, head } = await workerWorld(lead, (head) => ({
      oneSessionPerConnection: true,
      prompts: [
        {
          steps: [
            { mcp: { tool: "claim", arguments: { head, receipts: [], summary: "Checked." } } },
          ],
        },
      ],
    }));

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* seed;
        yield* dispatchFx();

        yield* waitUntil(() => fake.methods().includes("fake/mcp"), 8_000, "fake fx MCP reply");

        expect(sent(fake.received(), "fake/spawn")?.argv).toEqual([
          "acp",
          "--permission-mode",
          argvMode,
        ]);
        const outcome = decodeOutcome(sent(fake.received(), "fake/mcp"));
        expect(outcome.list.result.tools.map(({ name }) => name)).toEqual(WORKER_TOOL_NAMES);
        expect(outcome.call.result.content[0]?.text).toStartWith("Claim recorded for review:");

        const model = yield* waitFor(
          (m) => m.constellations.get(CID)?.graph.attempts[0]?.state === "review",
          8_000,
          "fx Claim"
        );

        const attempt = model.constellations.get(CID)!.graph.attempts[0]!;
        expect(attempt.claim).toMatchObject({ head, summary: "Checked." });
        expect(model.sessions.get(attempt.sessionId)?.session.permissionMode).toBe(worker);
      }).pipe(Effect.provide(layer))
    );
  },
  15_000
);

test("an internal fx claim hold ends the Turn unclaimed and the Lead hears that the Worker stopped", async () => {
  const { layer, seed, fake } = await workerWorld("auto", (head) => ({
    prompts: [
      {
        steps: [
          {
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "held-claim",
              kind: "other",
              name: "mcp_polaris_claim",
              title: "claim",
              status: "pending",
              rawInput: { head, receipts: [], summary: "Checked." },
              _meta: { fx: { toolCall: { mcp: { server: "polaris", tool: "claim" } } } },
            },
          },
          {
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "held-claim",
              status: "failed",
              rawOutput: "Held by fx auto review",
            },
          },
        ],
      },
    ],
  }));

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      yield* dispatchFx();

      const model = yield* waitFor(
        (m) =>
          m.sessions
            .get(LEAD)
            ?.turns.some((t) => t.prompt.includes("A stopped without claiming.")) === true,
        8_000,
        "Stopped digest to the Lead"
      );

      const attempt = model.constellations.get(CID)!.graph.attempts[0]!;
      expect(attempt.claim).toBeNull();
      expect(attempt.state).toBe("working");
      const worker = model.sessions.get(attempt.sessionId)!;
      expect(worker.session.state).toBe("idle");
      expect(worker.turns.map((turn) => turn.status)).toEqual(["completed", "completed"]);

      const turnId = worker.turns[0]!.id;

      const items = yield* (yield* EventStore).readTurnItems({
        turnIds: [turnId],
        upTo: model.sequence,
      });

      const held = items.get(turnId)?.find((item) => item.id === "held-claim");

      expect(held).toMatchObject({
        name: "mcp_polaris_claim",
        status: "failed",
        output: "Held by fx auto review",
      });
      expect(fake.methods()).not.toContain("fake/mcp");
    }).pipe(Effect.provide(layer))
  );
}, 15_000);

test("Auto Edits refuses fx dispatch and remote placement before a Worker Session is created", async () => {
  const { layer, seed, fake, head, repo } = await workerWorld("auto-edits", () => ({}));

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      const store = yield* EventStore;
      const rejection = yield* dispatchFx().pipe(Effect.flip);

      const expected = {
        message: "fx has no edits-only mode.",
        fix: "Set the Lead to supervised, auto or full access to dispatch fx workers.",
      };

      expect(rejection.findings).toEqual([
        expect.objectContaining({
          code: "E-HARNESS-PERMISSIONS",
          ...expected,
        }),
      ]);

      const placements = yield* RemotePlacements;

      const pending = yield* dispatchFx(HostId.make("worker-host")).pipe(
        Effect.flip,
        Effect.forkChild
      );

      const requests = yield* placements.watch.pipe(
        Stream.filter((requests) => requests.length > 0),
        Stream.runHead
      );

      const request = Option.getOrThrow(requests)[0]!;

      const error = yield* (yield* RemoteWorkers)
        .prepare(
          RemotePlacementRequest.make(
            Struct.assign(request, {
              graph: Constellation.make(
                Struct.assign(request.graph, { leadSessionId: SessionId.make("remote-lead") })
              ),
            })
          ),
          PreparedWorktree.make({
            repoPath: repo,
            worktree: repo,
            branch: "main",
            base: head,
            managed: false,
            managedBranch: false,
          })
        )
        .pipe(Effect.flip);

      yield* placements.resolve(request.id, RemotePlacementResponse.cases.Failed.make({ error }));
      const relayed = yield* Fiber.join(pending);

      expect(relayed.findings).toEqual([expect.objectContaining(expected)]);

      const model = yield* store.model;
      expect(model.constellations.get(CID)?.graph.attempts).toEqual([]);
      expect([...model.sessions.keys()]).toEqual([LEAD]);
      expect(fake.received()).toEqual([]);
    }).pipe(Effect.provide(layer))
  );
}, 15_000);

const leadAutoEdits = Effect.gen(function* () {
  yield* (yield* Engine).dispatch({
    commandId: CommandId.make("lead-auto-edits"),
    command: Command.cases.SetPermissionMode.make({
      sessionId: LEAD,
      permissionMode: "auto-edits",
    }),
    deviceLabel: "Test",
  });
  const model = yield* (yield* EventStore).model;

  expect(model.sessions.get(LEAD)?.session.permissionMode).toBe("auto-edits");
});

test("fx placement prepared under auto is refused if the Lead changes modes before owner commit", async () => {
  const { layer, seed, fake, head, repo } = await workerWorld("auto", () => ({}));

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      const placements = yield* RemotePlacements;

      const pending = yield* dispatchFx(HostId.make("worker-host")).pipe(
        Effect.flip,
        Effect.forkChild
      );

      const requests = yield* placements.watch.pipe(
        Stream.filter((items) => items.length > 0),
        Stream.runHead
      );

      const request = Option.getOrThrow(requests)[0]!;

      const attempt = yield* (yield* RemoteWorkers).prepare(
        request,
        PreparedWorktree.make({
          repoPath: repo,
          worktree: repo,
          branch: "main",
          base: head,
          managed: false,
          managedBranch: false,
        })
      );

      yield* leadAutoEdits;
      yield* placements.resolve(
        request.id,
        RemotePlacementResponse.cases.Prepared.make({
          attempt: Struct.assign(attempt, { hostId: request.worker.hostId }),
        })
      );

      const rejected = yield* Fiber.join(pending);

      expect(rejected.findings[0]).toMatchObject({
        code: "E-HARNESS-PERMISSIONS",
        message: "fx has no edits-only mode.",
      });
      const model = yield* (yield* EventStore).model;

      expect(model.constellations.get(CID)?.graph.attempts).toEqual([]);
      expect(fake.methods()).not.toContain("session/prompt");
    }).pipe(Effect.provide(layer))
  );
}, 15_000);

test("an fx Attempt queued for a worker slot refuses its first Turn after the Lead switches to Auto Edits", async () => {
  const gate = Latch.makeUnsafe(false);

  const { layer, seed, fake } = await workerWorld(
    "auto",
    () => ({}),
    () => gate.await
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      yield* dispatchFx();
      const initial = yield* (yield* EventStore).model;
      const worker = initial.constellations.get(CID)!.graph.attempts[0]!.sessionId;

      yield* leadAutoEdits;
      yield* Latch.open(gate);

      const final = yield* waitFor(
        (model) => model.sessions.get(worker)?.session.state === "failed",
        5_000,
        "fx startup permission refusal"
      );

      expect(final.sessions.get(worker)?.session.lastError).toContain(
        "E-HARNESS-PERMISSIONS fx has no edits-only mode."
      );
      expect(final.sessions.get(worker)?.session.permissionMode).toBe("auto");
      expect(final.sessions.get(worker)?.turns).toEqual([]);
      expect(fake.methods()).not.toContain("session/prompt");
    }).pipe(Effect.provide(layer))
  );
}, 15_000);

test("a running fx Worker retains its dispatched mode and Turn when the Lead switches to Auto Edits", async () => {
  const { layer, seed, fake } = await workerWorld("auto", () => ({
    oneSessionPerConnection: true,
    prompts: [{ steps: [{ waitForCancel: true }] }],
  }));

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      yield* dispatchFx();
      yield* waitUntil(() => fake.methods().includes("session/prompt"));
      const store = yield* EventStore;
      const initial = yield* store.model;
      const attempt = initial.constellations.get(CID)!.graph.attempts[0]!;

      yield* leadAutoEdits;
      const final = yield* store.model;
      const worker = final.sessions.get(attempt.sessionId)!;

      expect(worker.session.permissionMode).toBe("auto");
      expect(worker.turns.map((turn) => turn.status)).toEqual(["working"]);
      expect(final.constellations.get(CID)?.graph.attempts[0]).toEqual(attempt);
      expect(sent(fake.received(), "fake/spawn")?.argv).toEqual([
        "acp",
        "--permission-mode",
        "auto",
      ]);
      expect(fake.methods()).not.toContain("session/cancel");
    }).pipe(Effect.provide(layer))
  );
}, 15_000);

test("a queued remote fx Worker requests owner admission before sending its first Turn", async () => {
  const gate = Latch.makeUnsafe(false);

  const { layer, seed, fake, repo, head } = await workerWorld(
    "auto",
    () => ({}),
    () => gate.await
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      const store = yield* EventStore;
      const seedGraph = (yield* store.model).constellations.get(CID)!.graph;

      const graph = Constellation.make(
        Struct.assign(seedGraph, {
          id: ConstellationId.make("remote-graph"),
          hostId: HostId.make("owner-host"),
          leadSessionId: SessionId.make("remote-lead"),
        })
      );

      const attempt = yield* (yield* RemoteWorkers).prepare(
        RemotePlacementRequest.make({
          id: "remote-fx",
          graph,
          task: task(),
          worker: WorkerPlacement.cases.New.make({ hostId: HOST, selection: { harness: "fx" } }),
          sessionId: null,
          previous: null,
          baseHead: head,
          leadPermissionMode: "auto",
        }),
        PreparedWorktree.make({
          repoPath: repo,
          worktree: repo,
          branch: "main",
          base: head,
          managed: false,
          managedBranch: false,
        })
      );

      yield* (yield* RemoteAssignments).set(
        RemoteWorkerAssignment.make({
          graph: Constellation.make(Struct.assign(graph, { attempts: [attempt] })),
          attemptId: attempt.id,
          repoPath: repo,
        })
      );
      const storage = yield* TransferStorage;

      expect(yield* storage.packets).toEqual([]);
      yield* Latch.open(gate);

      const outbox = yield* ConstellationOutbox;

      const packets = yield* outbox.watch.pipe(
        Stream.filter((items) => items.length > 0),
        Stream.runHead,
        Effect.timeout("5 seconds")
      );

      const { entry } = Option.getOrThrow(packets)[0]!;

      expect(entry.command).toEqual(
        C.WorkerStartup.make({
          constellationId: graph.id,
          attemptId: attempt.id,
        })
      );
      expect(fake.methods()).not.toContain("session/prompt");

      const copy = fxWorkerModeFinding("fx", "auto-edits")!;
      yield* storage.ack(
        ConstellationRelayReceipt.cases.Refused.make({
          id: entry.id,
          rejection: ConstellationRejected.make({
            findings: [copy],
            revision: graph.revision,
            graph: null,
          }),
        })
      );

      const final = yield* waitFor(
        (model) => model.sessions.get(attempt.sessionId)?.session.state === "failed",
        5_000
      );

      expect(final.sessions.get(attempt.sessionId)?.turns).toEqual([]);
      expect(final.sessions.get(attempt.sessionId)?.session.lastError).toContain(
        "fx has no edits-only mode."
      );
    }).pipe(Effect.provide(layer))
  );
}, 15_000);
