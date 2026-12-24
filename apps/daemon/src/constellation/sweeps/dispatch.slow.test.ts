/**
 * Paired Sweeps end to end (ENG-1088, ENG-1102): one review Task through the production
 * composition, its workers recording with their own Sweep tools into the real store, what the
 * second worker is and isn't shown of the first, and what they agree on.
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
  SweepCoverage,
  TaskDefinition,
  TaskId,
  TaskSweep,
  type TurnId,
  type VulnerabilityDraft,
  VulnerabilityEvidence,
  VulnerabilityLocation,
  Workspace,
  WorkerPlacement,
} from "@polaris/protocol";
import { Deferred, Effect, Layer, Predicate, type Schema, Stream } from "effect";
import { Engine, EngineConfig } from "../../engine/Engine.ts";
import { C, CID, HOST, LEAD, WS } from "../../engine/constellation.testing.ts";
import { decideSession } from "../../engine/session.ts";
import {
  fakeServices,
  makeFakes,
  makeFakeDriver,
  type FakeDriver,
  pendingReviewCheckoutGit,
} from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { makeRepo, removeTempDir } from "../../git/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { posixTest } from "../../platform/testing.ts";
import { HostResources } from "../../resources/index.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/model.ts";
import { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { fingerprintsOf } from "../../vulnerabilities/fingerprint.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { ConstellationHarness } from "../composition/attachments.ts";
import { constellationServices } from "../composition/index.ts";
import { session } from "../delivery/testing.ts";
import { ConstellationLiveness } from "../liveness.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { constellationGitLayer } from "../transfers/index.ts";

const test = posixTest("worker worktrees are made with POSIX paths here");

const SR = TaskId.make("SR");

const CODEX = { harness: "codex", model: "gpt-6-sol", daybreak: true };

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

/** Recorded by an earlier Sweep, before the review: both pairs re-check it. */
const REDIRECT: VulnerabilityDraft = {
  title: "Open redirect on sign-in",
  severity: "medium",
  locations: [
    VulnerabilityLocation.cases.Code.make({
      path: "apps/api/login.ts",
      lines: { start: 3, end: 9 },
    }),
  ],
  description: "The return address is not checked against the site's own.",
  attackScenario: "A link sends a signed-in user on to an attacker's page.",
  suggestedFix: null,
  evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
  cwe: "CWE-601",
};

const QUESTION = "Is the tenant id in the query string a known risk?";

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

const startsTurns = (kind: string) => {
  const sent = Deferred.makeUnsafe<TurnId>();

  const driver = makeFakeDriver(kind, {
    onTurn: (input) => {
      Deferred.doneUnsafe(sent, Effect.succeed(input.turnId));

      return [HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt })];
    },
  });

  return { driver, sent: Deferred.await(sent) };
};

/** The worker's own Polaris tool, as its Harness calls it. */
const call = (driver: FakeDriver, name: string, input: typeof Schema.Json.Type) =>
  Effect.promise(() =>
    driver.sessions[0]!.options.constellations![0]!.tools.find((t) => t.name === name)!.call(input)
  );

/** What the tool answered the agent, as text; a refusal is thrown. */
const tool = Effect.fnUntraced(function* (
  driver: FakeDriver,
  name: string,
  input: typeof Schema.Json.Type
) {
  const result = yield* call(driver, name, input);

  expect(result.isError).not.toBe(true);

  return result.content.map((part) => ("text" in part ? part.text : "")).join("\n");
});

/** The refusal the tool answered, as text. */
const refused = Effect.fnUntraced(function* (
  driver: FakeDriver,
  name: string,
  input: typeof Schema.Json.Type
) {
  const result = yield* call(driver, name, input);

  expect(result.isError).toBe(true);

  return result.content.map((part) => ("text" in part ? part.text : "")).join("\n");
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
    Layer.provideMerge(Engine.layer.pipe(Layer.provideMerge(seeded)))
  );
};

test("one review Task dispatches a worker per pair, each sweeps without seeing the other's work, and status and the feed say what they agree on", async () => {
  const root = await makeRepo({ "README.md": "hello\n", ".gitignore": "*.sqlite*\n" });
  const { driver: codex, sent: codexSent } = startsTurns("codex");
  const { driver: claude, sent: claudeSent } = startsTurns("claude");

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const graphs = yield* Constellations;
          const store = yield* EventStore;
          const vulnerabilities = yield* Vulnerabilities;

          // An earlier Sweep, before the review: its record is both pairs' to re-check.
          const lead = yield* vulnerabilities.agent(LEAD);

          const before = (id: string, command: VulnerabilityCommand) =>
            vulnerabilities.command({
              workspaceId: WS,
              caller: lead.caller,
              commandId: CommandId.make(id),
              command,
            });

          yield* before("before-start", VulnerabilityCommand.StartSweep({ scope: "apps/api" }));
          yield* before(
            "before-record",
            VulnerabilityCommand.Record({
              draft: REDIRECT,
              fingerprints: fingerprintsOf(REDIRECT, null),
              known: null,
            })
          );
          yield* before(
            "before-finish",
            VulnerabilityCommand.FinishSweep({
              coverage: new SweepCoverage({ clean: [], notChecked: [] }),
              noLongerFinds: [],
            })
          );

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
                      pairs: [{ harness: "codex", model: "daybreak-blue" }, CLAUDE],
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

          const starts = yield* store.subscribe({
            filter: (item) =>
              Predicate.isTagged(item, "Event") &&
              Predicate.isTagged(item.envelope.event, "TurnStarted"),
          });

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

          const model = yield* store.model;
          const attempts = model.constellations.get(CID)!.graph.attempts;

          const workerIds = new Set(attempts.map((attempt) => attempt.sessionId));
          expect(workerIds.size).toBe(2);

          const committed = yield* starts.pipe(
            Stream.filter((item) => Predicate.isTagged(item, "Event")),
            Stream.map((item) => item.envelope.event),
            Stream.filter(
              (event) =>
                Predicate.isTagged(event, "TurnStarted") && workerIds.has(event.turn.sessionId)
            ),
            Stream.take(2),
            Stream.runCollect
          );

          const turns = new Map(
            committed.flatMap((event) =>
              Predicate.isTagged(event, "TurnStarted")
                ? [[event.turn.sessionId, event.turn.id] as const]
                : []
            )
          );

          expect(turns.get(attempts[0]!.sessionId)).toBe(yield* codexSent);
          expect(turns.get(attempts[1]!.sessionId)).toBe(yield* claudeSent);
          expect(
            [codex, claude].map((driver) => driver.sessions.map((session) => session.turns.length))
          ).toEqual([[1], [1]]);

          const ran = attempts.map((attempt) => {
            const worker = model.sessions.get(attempt.sessionId)!.session;

            return { task: String(attempt.taskId), harness: worker.harness, model: worker.model };
          });

          expect(ran).toEqual([
            { task: "SR-1", harness: CODEX.harness, model: CODEX.model },
            { task: "SR-2", ...CLAUDE },
          ]);
          expect(new Set(attempts.map((a) => a.worktree)).size).toBe(2);
          expect(new Set(attempts.map((a) => a.branch)).size).toBe(2);
          expect(codex.sessions[0]!.options.model).toBe(CODEX.model);

          const created = yield* store.readEvents({
            sessionId: attempts[0]!.sessionId,
            eventTypes: ["SessionCreated"],
            after: 0,
            upTo: model.sequence,
          });

          expect(created[0]?.event).toMatchObject({ session: CODEX });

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
          expect((yield* vulnerabilities.book(WS)).sweeps.size).toBe(1);

          // The first pair sweeps and asks the Lead. The Lead's checkout record does not come along.
          yield* tool(codex, "sweep_start", { scope: "apps/api" });
          yield* tool(codex, "vulnerability_record", { ...SQLI, severity: "high" });
          yield* tool(codex, "ask", { text: QUESTION });

          const started = yield* tool(claude, "sweep_start", { scope: "apps/api" });

          expect(started).toContain("Sweep S-3 started on apps/api");
          expect(started).toContain("No Open Vulnerabilities are recorded in this checkout.");
          expect(started).not.toContain("SQL injection");

          const listed = yield* tool(claude, "vulnerabilities", { status: "all" });

          expect(listed).not.toContain("SQL injection");
          expect(listed).toContain("Sweeps, newest first (1):");
          expect(listed).not.toContain("S-2");
          expect(listed).not.toContain("gpt-6-sol");

          for (const hidden of [{ id: "V-1" }, { id: "V-2" }, { sweep: "S-2" }])
            expect(yield* refused(claude, "vulnerabilities", hidden)).toContain("E-UNKNOWN");

          expect(
            yield* refused(claude, "vulnerability_record", {
              ...IDOR,
              severity: "medium",
              known: "V-2",
            })
          ).toContain("E-UNKNOWN");
          expect(
            yield* refused(claude, "vulnerability_record", { id: "V-2", suggestedFix: "Bind it." })
          ).toContain("E-UNKNOWN");

          // The same flaw, found on its own: one record in the store, shown as its own find.
          const same = yield* tool(claude, "vulnerability_record", {
            ...SQLI,
            severity: "critical",
          });

          expect(same).toContain("Recorded V-2.");
          expect(same).toContain("V-2 · Critical · Reasoned · Open");
          expect(same).toContain(SQLI.title);
          expect(same).not.toContain("Already recorded");
          expect(same).not.toContain("S-2");
          expect((yield* vulnerabilities.book(WS)).vulnerabilities.size).toBe(1);

          const shared = yield* tool(claude, "vulnerabilities", { id: "V-2" });

          expect(shared).toContain("Found by: S-3 (Critical)");
          expect(shared).toContain("Text held until SR settles");
          expect(shared).not.toContain("High");
          expect(shared).not.toContain("concatenating");

          yield* tool(claude, "vulnerability_record", { ...IDOR, severity: "medium" });

          // Its status, as text and as JSON, leaves out its sibling's question and the agreement.
          for (const json of [false, true]) {
            const status = yield* tool(claude, "status", { json });

            expect(status).toContain(
              'SR-1 · "Security review · codex gpt-6-sol · Daybreak" · task · working'
            );
            expect(status).toContain("its work is held from you until SR settles");
            expect(status).toContain("Agreement: held from every agent until SR settles.");
            expect(status).not.toContain(QUESTION);
            expect(status).not.toContain("Found by");
          }

          // Nor can it read its sibling's session, or find it in a search.
          const sibling = attempts[0]!.sessionId;

          expect(yield* refused(claude, "read_history", { session: sibling })).toContain(
            "E-SWEEP-INDEPENDENT"
          );
          expect(
            yield* tool(claude, "search_history", { query: "gpt-6-sol", scope: "host" })
          ).toContain("No matches");
          expect(
            yield* tool(claude, "search_history", { query: "claude-mythos-5-2", scope: "host" })
          ).toContain("1 matches");
          expect(yield* tool(claude, "sessions", { scope: "host" })).not.toContain(sibling);

          // The Lead waits for the agreement until the Round settles (V-365).
          const leading = { kind: "session", sessionId: LEAD } as const;
          const waiting = yield* graphs.status(leading, CID, false);

          expect(waiting.summary).toContain("Agreement: held from every agent until SR settles.");
          expect(waiting.summary).not.toContain("Found by");

          // The user sees all of it.
          const midway = yield* graphs.status({ kind: "user" }, CID, false);

          expect(midway.summary).toContain(QUESTION);
          expect(midway.summary).toContain("Agreement · 0 of 2 pairs finished · not final");
          expect(midway.summary).toContain("Found by both (1): V-2");
          expect(midway.summary).toContain("Found by fewer so far, a pair still sweeping (1): V-3");

          for (const driver of [codex, claude])
            yield* tool(driver, "sweep_finish", { clean: ["apps/api/health.ts"], notChecked: [] });

          const book = yield* vulnerabilities.agentBook(WS, attempts[1]!.sessionId);

          const sides = (sessionId: SessionId) =>
            [...book.sweeps.values()].find((sweep) => sweep.sessionId === sessionId)?.pairing;

          expect(sides(LEAD)).toBeUndefined();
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
            [...book.vulnerabilities.values()],
            [...book.sweeps.values()]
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

          // Both Sweeps are done, but the Round runs until both pairs' work is accepted.
          expect((yield* graphs.status(leading, CID, false)).summary).not.toContain("Found by");

          const settled = yield* graphs.status({ kind: "user" }, CID, false);

          expect(settled.summary).toContain("Agreement · 2 of 2 pairs finished\n");
          expect(settled.summary).toContain("Found by both (1): V-2");
          expect(settled.summary).toContain("Found by one (1): V-3");
          expect(settled.summary).toContain(
            'Severity disagreements (1): V-2 (codex "gpt-6-sol" · Daybreak: high, claude "claude-mythos-5-2": critical)'
          );

          yield* store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.ConstellationStateChanged.make({
                  constellationId: CID,
                  revision: settled.revision + 1,
                  state: "archived",
                }),
              ]),
          });

          expect((yield* graphs.status(leading, CID, false)).summary).toContain(
            "Found by both (1): V-2"
          );
        })
      ).pipe(Effect.provide(layerAt(root, [codex, claude])))
    );
  } finally {
    removeTempDir(root);
  }
}, 60_000);
