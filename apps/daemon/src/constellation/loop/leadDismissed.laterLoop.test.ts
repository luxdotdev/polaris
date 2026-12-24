/**
 * V-412 (ADR 0146): a Loop lists every Lead dismissal standing in its library, whichever
 * Constellation's Lead made it and whenever the Loop was declared.
 */
import { describe, expect, test } from "bun:test";
import {
  Actor,
  CommandId,
  Constellation,
  ConstellationId,
  CountSource,
  DomainEvent,
  ExitCondition,
  Loop,
  LoopReading,
  SessionId,
  VulnerabilityId,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer, Schema } from "effect";
import { A, dispatched, LEAD, WS } from "../../engine/constellation.testing.ts";
import { sessionVulnerabilityTools, unavailableSessions } from "../../mcp/sessions/index.ts";
import { idempotency } from "../../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../../mcp/tools/vulnerabilities.ts";
import { leadDismissTool } from "../../mcp/tools/vulnerabilityDismiss.ts";
import { EventStore } from "../../store/EventStore.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import {
  AT,
  finish,
  fixtureSession,
  layerAt,
  record,
  start,
} from "../../vulnerabilities/service.testing.ts";
import { graphData } from "../data.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { readCount } from "./check.ts";
import { leadDismissedLines, leadDismissalLines } from "./format.ts";
import { completedDismissals, leadDismissalsIn } from "./leadDismissals.ts";
import { loopChecksLayer } from "./host.ts";

/** `dispatched()`'s worker: its Attempt in CID covers its unstamped Workspace-directory Sweep. */
const WORKER = SessionId.make("worker");

const OTHER_LEAD = SessionId.make("other-lead");

const C2 = ConstellationId.make("c-two");

const HIGH = CountSource.cases.OpenVulnerabilities.make({ severity: "high" });

const textOf = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ text: Schema.String })));

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const countLoop = new Loop({
  taskId: A,
  until: ExitCondition.cases.Count.make({ of: HIGH, atMost: 0 }),
  cap: 3,
  round: 1,
  status: "running",
  rounds: [],
  endedBy: null,
  endedReason: null,
  handedUpAt: null,
  handedUpReason: null,
});

/** C2: a Count Loop over its Lead's checkout, the Workspace directory, and no Sweep of its own. */
const c2 = (state: Constellation["state"]) =>
  new Constellation({
    ...graphData(dispatched().graph),
    id: C2,
    leadSessionId: OTHER_LEAD,
    attempts: [],
    loops: [countLoop],
    state,
  });

const started = (graph: Constellation) =>
  DomainEvent.cases.ConstellationStarted.make({
    constellationId: graph.id,
    revision: graph.revision,
    constellation: graph,
  });

const leadDismiss = Effect.gen(function* () {
  const service = yield* Vulnerabilities;

  const sessions = {
    ...unavailableSessions,
    vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
  };

  const caller = { sessionId: LEAD, ids: idempotency() };
  const tools = [...vulnerabilityTools(caller, sessions), leadDismissTool(caller, sessions)];
  const dismiss = tools.find((t) => t.name === "vulnerability_dismiss")!;

  const answer = yield* Effect.promise(() =>
    dismiss.call({ id: "V-1", reason: "false-positive", note: "Waved through." })
  );

  expect(textOf(answer.content)[0]?.text).toStartWith("V-1: Dismissed by the Lead of c1");
});

const userDismiss = Effect.gen(function* () {
  yield* (yield* Vulnerabilities).command({
    workspaceId: WS,
    caller: VulnerabilityCaller.User({ actor: Actor.cases.Client.make({}) }),
    commandId: CommandId.make("user-dismiss-v1"),
    command: VulnerabilityCommand.Dismiss({
      vulnerabilityId: VulnerabilityId.make("V-1"),
      reason: "false-positive",
      note: "Mine.",
    }),
  });
});

const checks = Layer.provide(loopChecksLayer, Layer.mock(ConstellationWorktrees)({}));

/** What C2's Loop reports: its reading, the books summary and its completion. */
const c2Reports = Effect.gen(function* () {
  const { reading } = yield* readCount(c2("running"), HIGH, A);
  const books = yield* (yield* Vulnerabilities).books(WS);
  const summary = books.loops.find((entry) => entry.constellationId === C2)!;
  const model = yield* EventStore.use((s) => s.model);

  if (!LoopReading.guards.Count(reading)) throw new Error("not a Count reading");

  return {
    count: reading.count,
    reading: (reading.leadDismissed ?? []).map((e) => [String(e.id), e.by ?? null]),
    lines: leadDismissedLines(reading),
    summary: {
      high: summary.open.critical + summary.open.high,
      leadDismissed: summary.leadDismissed,
    },
    completion: leadDismissalsIn(C2)(model).map((e) => [String(e.id), e.by ?? null]),
    completionLines: leadDismissalLines(leadDismissalsIn(C2)(model)),
    closed: completedDismissals(model, c2("completed")),
  };
});

/**
 * V-1: CID's worker found it in the Workspace directory; `before` runs with only CID started,
 * then C2 is declared with a Count Loop over the same checkout.
 */
const world = <A, E>(
  before: Effect.Effect<unknown, E, EventStore | Vulnerabilities>,
  after: Effect.Effect<A, E, EventStore | Vulnerabilities>
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* commit([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: `/code/${WS}`,
            name: "ws",
            isGitRepo: false,
            worktreeRoot: `/code/${WS}.worktrees`,
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...[LEAD, WORKER, OTHER_LEAD].map((id) =>
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(id, WS, "claude", "claude-opus-5-5"),
          })
        ),
        started(dispatched().graph),
      ]);
      yield* start(WORKER);
      yield* record(WORKER, "Critical auth bypass in root");
      yield* finish(WORKER);
      yield* before;
      yield* commit([started(c2("running"))]);

      return yield* after;
    }).pipe(Effect.orDie, Effect.provide(checks.pipe(Layer.provideMerge(layerAt(":memory:")))))
  );

describe("V-412: a Loop declared after a Lead dismissal lists it", () => {
  test("CID's Lead dismisses first; C2's later Loop lists it, labelled CID, in every report", () =>
    world(
      leadDismiss,
      Effect.gen(function* () {
        const reports = yield* c2Reports;

        // What C2's Loop counts is unchanged: the dismissed record reads 0.
        expect(reports.count).toBe(0);
        expect(reports.summary).toEqual({ high: 0, leadDismissed: 1 });
        expect(reports.reading).toEqual([["V-1", "c1"]]);
        expect(reports.completion).toEqual([["V-1", "c1"]]);
        expect(reports.lines.join("\n")).toContain(
          'V-1 (High, False positive, by the lead of "Constellation c1"): "Waved through."'
        );
        expect(reports.completionLines.join("\n")).toContain('by the lead of "Constellation c1"');
        expect(reports.closed?.map((e) => String(e.id))).toEqual(["V-1"]);
      })
    ));

  test("with no Lead dismissal in its library, C2's Loop lists none", () =>
    world(
      Effect.void,
      Effect.gen(function* () {
        const reports = yield* c2Reports;

        expect(reports.count).toBe(1);
        expect(reports.summary).toEqual({ high: 1, leadDismissed: 0 });
        expect(reports.reading).toEqual([]);
        expect(reports.lines).toEqual([]);
        expect(reports.completion).toEqual([]);
      })
    ));

  test("the user's own dismissal is never listed as a Lead's", () =>
    world(
      userDismiss,
      Effect.gen(function* () {
        const reports = yield* c2Reports;

        expect(reports.count).toBe(0);
        expect(reports.summary).toEqual({ high: 0, leadDismissed: 0 });
        expect(reports.reading).toEqual([]);
        expect(reports.completion).toEqual([]);
      })
    ));
});
