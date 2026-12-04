/**
 * Paired Sweeps end to end (ENG-1088): one review Task through the production composition, its
 * workers recording with their own Sweep tools into the real store, and what they agree on.
 */
import { expect } from "bun:test";
import { join } from "node:path";
import {
  CommandId,
  Constellation,
  ConstellationSettings,
  DomainEvent,
  HostId,
  HostResourcesSnapshot,
  PlanOperation,
  type SessionId,
  sweepAgreements,
  TaskDefinition,
  TaskId,
  TaskSweep,
  Workspace,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect, Layer, type Schema, Stream } from "effect";
import { Engine, EngineConfig } from "../../engine/Engine.ts";
import { C, CID, HOST, LEAD, WS } from "../../engine/constellation.testing.ts";
import { decideSession } from "../../engine/session.ts";
import {
  fakeServices,
  makeFakes,
  makeFakeDriver,
  type FakeDriver,
  pendingReviewCheckoutGit,
  waitUntil,
} from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { makeRepo, removeTempDir } from "../../git/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { posixTest } from "../../platform/testing.ts";
import { HostResources } from "../../resources/index.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/model.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { ConstellationHarness } from "../composition/attachments.ts";
import { constellationServices } from "../composition/index.ts";
import { session } from "../delivery/testing.ts";
import { ConstellationLiveness } from "../liveness.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { trustedSetup } from "../setup/trust.testing.ts";
import { constellationGitLayer } from "../transfers/index.ts";

const test = posixTest("worker worktrees are made with POSIX paths here");

const SR = TaskId.make("SR");

const CODEX = { harness: "codex", model: "daybreak-blue" };

const CLAUDE = { harness: "claude", model: "claude-mythos-5-2" };

const SQLI = {
  title: "SQL injection in the search route",
  locations: [{ path: "apps/api/search.ts", startLine: 10, endLine: 14 }],
  description: "The query is built by concatenating the search term.",
  attackScenario: "Anyone signed in reads other tenants' rows with a crafted term.",
  cwe: "CWE-89",
};

const IDOR = {
  title: "Invoices are read by id without an owner check",
  locations: [{ path: "apps/api/invoices.ts", startLine: 40, endLine: 52 }],
  description: "The handler loads the invoice by id alone.",
  attackScenario: "A signed-in user reads another tenant's invoices by counting ids.",
  cwe: "CWE-639",
};

const empty = Effect.succeed(
  HostResourcesSnapshot.make({
    resources: [],
    resourceLeases: [],
    waiting: [],
    overdueLeaseIds: [],
    workerCap: { cap: 4, default: 4, working: 0, waiting: 0 },
  })
);

const resources = Layer.succeed(HostResources)({
  get: empty,
  declare: () => empty,
  remove: () => empty,
  release: () => empty,
  setWorkerCap: () => empty,
  acquire: () => Effect.die("unused process lease"),
  acquireWorker: () => Effect.void,
});

const startsTurns = (kind: string) =>
  makeFakeDriver(kind, {
    onTurn: (input) => [HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt })],
  });

/** The worker's own Polaris tool, as its Harness calls it. */
const call = (driver: FakeDriver, name: string, input: typeof Schema.Json.Type) =>
  Effect.promise(() =>
    driver.sessions[0]!.options.constellations![0]!.tools.find((t) => t.name === name)!.call(input)
  );

const tool = Effect.fnUntraced(function* (
  driver: FakeDriver,
  name: string,
  input: typeof Schema.Json.Type
) {
  const result = yield* call(driver, name, input);

  expect(result.isError).not.toBe(true);
});

const layerAt = (root: string, drivers: ReadonlyArray<FakeDriver>) => {
  const base = Layer.mergeAll(
    constellationGitLayer(join(root, "transfers.sqlite")),
    McpTokens.layer(join(root, "mcp.sqlite")),
    ConstellationLiveness.layer,
    Vulnerabilities.layer,
    resources,
    Layer.succeed(ConstellationOwner)(HOST),
    fakeServices(makeFakes(), drivers),
    pendingReviewCheckoutGit,
    Layer.succeed(EngineConfig)({ idleTimeout: "1 hour", checkpointSweepInterval: null })
  ).pipe(Layer.provideMerge(EventStore.layerSqlite(join(root, "state.sqlite"))));

  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const at = new Date().toISOString();

      yield* store
        .commit({
          commandId: CommandId.make("seed"),
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.WorkspaceRegistered.make({
                workspace: new Workspace({
                  id: WS,
                  name: "repo",
                  path: root,
                  isGitRepo: true,
                  worktreeRoot: `${root}.worktrees`,
                  hidden: false,
                  registeredAt: at,
                }),
              }),
              ...decideSession(undefined, {
                type: "session.fork",
                session: patchSession(session(LEAD), { cwd: root }),
              }).events,
              DomainEvent.cases.ConstellationStarted.make({
                constellationId: CID,
                revision: 0,
                constellation: new Constellation({
                  id: CID,
                  hostId: HOST,
                  workspaceId: WS,
                  leadSessionId: LEAD,
                  name: "Review",
                  state: "running",
                  revision: 0,
                  settings: ConstellationSettings.make({}),
                  tasks: [],
                  attempts: [],
                  pendingNotifications: [],
                  createdAt: at,
                  updatedAt: at,
                }),
              }),
            ]),
        })
        .pipe(Effect.orDie);
    })
  ).pipe(Layer.provideMerge(ConstellationHarness.layer.pipe(Layer.provideMerge(base))));

  return constellationServices.pipe(
    Layer.provideMerge(trustedSetup),
    Layer.provideMerge(Engine.layer.pipe(Layer.provideMerge(seeded)))
  );
};

test("one review Task dispatches a worker per pair, each sweeps on its own, and status and the feed say what they agree on", async () => {
  const root = await makeRepo({ "README.md": "hello\n", ".gitignore": "*.sqlite*\n" });
  const codex = startsTurns("codex");
  const claude = startsTurns("claude");

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const graphs = yield* Constellations;
          const store = yield* EventStore;
          const vulnerabilities = yield* Vulnerabilities;

          yield* graphs.command(
            { kind: "user" },
            CommandId.make("plan"),
            C.Plan.make({
              constellationId: CID,
              operations: [
                PlanOperation.cases.Add.make({
                  task: new TaskDefinition({
                    id: SR,
                    title: "Security review",
                    kind: "task",
                    brief: "Look hardest at tenant isolation.",
                    sweep: TaskSweep.cases.Paired.make({
                      scope: "apps/api",
                      pairs: [CODEX, CLAUDE],
                    }),
                  }),
                }),
              ],
            })
          );

          // A worker on another Host could not record into this Host's Vulnerabilities.
          const away = yield* graphs
            .command(
              { kind: "user" },
              CommandId.make("dispatch-away"),
              C.Dispatch.make({
                constellationId: CID,
                tasks: [
                  {
                    taskId: SR,
                    worker: WorkerPlacement.cases.New.make({ hostId: HostId.make("other-host") }),
                  },
                ],
              })
            )
            .pipe(Effect.flip);

          expect(away.findings.map((f) => f.code)).toEqual(["E-SWEEP-HOST"]);
          expect((yield* store.model).constellations.get(CID)!.graph.attempts).toEqual([]);

          // The Lead names the one Task; what it chose for the worker does not move a pair.
          yield* graphs.command(
            { kind: "user" },
            CommandId.make("dispatch"),
            C.Dispatch.make({
              constellationId: CID,
              tasks: [
                {
                  taskId: SR,
                  worker: WorkerPlacement.cases.New.make({
                    hostId: HOST,
                    selection: { harness: "codex", model: "gpt-6.1-sol" },
                  }),
                },
              ],
            })
          );

          yield* waitUntil(
            () =>
              [codex, claude].every(
                (driver) => driver.sessions.length === 1 && driver.sessions[0]!.turns.length === 1
              ),
            5000,
            "both workers' first Turns"
          );

          const model = yield* store.model;
          const attempts = model.constellations.get(CID)!.graph.attempts;

          const ran = attempts.map((attempt) => {
            const worker = model.sessions.get(attempt.sessionId)!.session;

            return { task: String(attempt.taskId), harness: worker.harness, model: worker.model };
          });

          expect(ran).toEqual([
            { task: "SR-1", ...CODEX },
            { task: "SR-2", ...CLAUDE },
          ]);
          expect(new Set(attempts.map((a) => a.worktree)).size).toBe(2);
          expect(new Set(attempts.map((a) => a.branch)).size).toBe(2);
          expect(codex.sessions[0]!.options.model).toBe(CODEX.model);

          const prompt = claude.sessions[0]!.turns[0]!.prompt;

          expect(prompt).toContain("Task: SR-2 · Security review · claude claude-mythos-5-2");
          expect(prompt).toContain('sweep_start { scope: "apps/api" }');
          expect(prompt).toContain("Look hardest at tenant isolation.");

          // A pairing is not an agent's to give: the tool takes none, and no Sweep starts.
          const forged = yield* call(codex, "sweep_start", {
            scope: "apps/api",
            pairing: { constellationId: CID, taskId: "OTHER", worker: "SR-2", pairs: 9 },
          });

          expect(forged.isError).toBe(true);
          expect((yield* vulnerabilities.book(WS)).sweeps.size).toBe(0);

          // Each worker sweeps with its own tools.
          yield* tool(codex, "sweep_start", { scope: "apps/api" });
          yield* tool(codex, "vulnerability_record", { ...SQLI, severity: "high" });
          yield* tool(claude, "sweep_start", { scope: "apps/api" });
          yield* tool(claude, "vulnerability_record", { ...SQLI, severity: "critical" });
          yield* tool(claude, "vulnerability_record", { ...IDOR, severity: "medium" });

          const midway = yield* graphs.status({ kind: "user" }, CID, false);

          expect(midway.summary).toContain("Agreement · 0 of 2 pairs finished · not final");
          expect(midway.summary).toContain("Found by both (1): V-1");
          expect(midway.summary).toContain("Found by fewer so far, a pair still sweeping (1): V-2");

          for (const driver of [codex, claude])
            yield* tool(driver, "sweep_finish", { clean: ["apps/api/health.ts"], notChecked: [] });

          // The Lead's own Sweep is no side of the comparison.
          const lead = yield* vulnerabilities.agent(LEAD);

          expect(lead.caller.pairing).toBeNull();

          const [first] = Array.from(
            yield* vulnerabilities.watch(WS).pipe(Stream.take(1), Stream.runCollect)
          );

          if (first?._tag !== "Snapshot") throw new Error("expected the feed's Snapshot");

          const sides = (sessionId: SessionId) =>
            first.list.sweeps.find((sweep) => sweep.sessionId === sessionId)?.pairing;

          expect(sides(attempts[0]!.sessionId)).toMatchObject({
            constellationId: CID,
            taskId: "SR",
            worker: "SR-1",
            ...CODEX,
            pairs: 2,
            partitioned: false,
          });
          expect(sides(attempts[1]!.sessionId)).toMatchObject({ worker: "SR-2", ...CLAUDE });

          const [agreement, ...others] = sweepAgreements(
            first.list.vulnerabilities,
            first.list.sweeps
          );

          expect(others).toEqual([]);
          expect(agreement).toMatchObject({
            taskId: "SR",
            settled: true,
            foundByAll: 1,
            foundBySome: 1,
            foundPending: 0,
            severityDisagreements: 1,
          });

          const settled = yield* graphs.status({ kind: "user" }, CID, false);

          expect(settled.summary).toContain("Agreement · 2 of 2 pairs finished\n");
          expect(settled.summary).toContain("Found by both (1): V-1");
          expect(settled.summary).toContain("Found by one (1): V-2");
          expect(settled.summary).toContain(
            "Severity disagreements (1): V-1 (codex daybreak-blue: high, claude claude-mythos-5-2: critical)"
          );
        })
      ).pipe(Effect.provide(layerAt(root, [codex, claude])))
    );
  } finally {
    removeTempDir(root);
  }
});
