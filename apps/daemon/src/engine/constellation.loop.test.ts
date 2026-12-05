import { expect, test } from "bun:test";
import {
  AttemptCause,
  CheckReceipt,
  Claim,
  CountSource,
  ExitCondition,
  LoopAction,
  LoopReading,
  PlanOperation,
  ReviewAction,
  SessionId,
  TaskDefinition,
  TaskId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { attentionOf } from "../constellation/attention.ts";
import { notificationLine } from "../constellation/delivery/format.ts";
import { decideConstellationJournal } from "../constellation/journal.ts";
import { checkDue, currentRound, loopOf, roundBasis } from "../constellation/loop/model.ts";
import { projectTask } from "../constellation/projections.ts";
import { statusOutline } from "../constellation/status.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { decideConstellation } from "./constellation.ts";
import {
  B,
  C,
  CID,
  LEAD,
  apply,
  ctx,
  draft,
  foldDecision,
  planned,
  task,
} from "./constellation.testing.ts";

const L = TaskId.make("L");

const C1 = TaskId.make("C1");

const C2 = TaskId.make("C2");

const F1 = TaskId.make("F1");

const lint = ExitCondition.cases.Command.make({ command: "bun run lint" });

const checks = ExitCondition.cases.Checks.make({});

const noHigh = ExitCondition.cases.Count.make({
  of: CountSource.cases.OpenVulnerabilities.make({ severity: "high" }),
  atMost: 0,
});

const child = (id: TaskId, parent: TaskId, deps: ReadonlyArray<TaskId> = []) =>
  new TaskDefinition({ id, title: id, brief: `Run ${id}`, deps: [...deps], kind: "task", parent });

const loop = (until: ExitCondition, cap = 3) =>
  new TaskDefinition({
    id: L,
    title: "Lint until clean",
    brief: "",
    kind: "task",
    loop: { until, cap },
  });

/** L loops over C1 → C2; B waits on the Loop. */
const looped = (until: ExitCondition, cap = 3) =>
  planned([loop(until, cap), child(C1, L), child(C2, L, [C1]), task(B, [L])]);

let serial = 0;

/** One Attempt on `id` from dispatch to its Claim in review, with the Claim's receipts. */
const claimedOn = (
  record: ConstellationRecord,
  id: TaskId,
  receipts: ReadonlyArray<typeof CheckReceipt.Type> = []
) => {
  serial += 1;
  const previous = record.graph.attempts.findLast((a) => a.taskId === id);
  const session = SessionId.make(`worker-${serial}`);

  const attempt = draft(
    id,
    `a${serial}`,
    session,
    previous === undefined
      ? AttemptCause.cases.Initial.make({})
      : AttemptCause.cases.Followup.make({ ref: previous.id })
  );

  const started = apply(
    record,
    C.Dispatch.make({
      constellationId: CID,
      tasks: [{ taskId: id, worker: WorkerPlacement.cases.Existing.make({ sessionId: session }) }],
    }),
    ctx({ attempts: [attempt] })
  );

  const head = `head-${serial}`;

  const claim = new Claim({
    branch: attempt.branch,
    head,
    commits: [head],
    receipts: [...receipts],
    notDone: [],
    followups: [],
    questions: [],
    outsideArea: [],
    decisions: [],
    summary: "Done.",
  });

  const inReview = apply(
    started,
    C.WorkerClaim.make({ constellationId: CID, attemptId: attempt.id, claim }),
    ctx({
      binding: { kind: "session", sessionId: session },
      claimProbe: { dirtyPaths: [], branch: attempt.branch, head },
    })
  );

  return { inReview, attempt, head };
};

/** One Attempt on `id` from dispatch to the Lead's Accept. */
const run = (
  record: ConstellationRecord,
  id: TaskId,
  receipts: ReadonlyArray<typeof CheckReceipt.Type> = []
) => {
  const { inReview, attempt, head } = claimedOn(record, id, receipts);

  return apply(
    inReview,
    C.Review.make({
      constellationId: CID,
      attemptId: attempt.id,
      revision: inReview.graph.attempts.at(-1)!.revision,
      action: ReviewAction.cases.Accept.make({ mergedHead: head, receipts: [] }),
    })
  );
};

const round = (record: ConstellationRecord) => run(run(record, C1), C2);

const reported = (label: string, exitCode: number) =>
  CheckReceipt.cases.Reported.make({ label, text: label, exitCode });

const HEAD = "lead-head";

const exitedWith = (reading: typeof LoopReading.Type) =>
  Predicate.isTagged(reading, "Command") && reading.exitCode !== null;

const PROCESS = { pid: 4242, pgid: 4242, started: "t0", boot: "b0" };

/**
 * The Daemon's record of a run on the Round as it stands, when the decider takes it: the run
 * before anything is spawned, then (`spawn`) its process.
 */
const started = (record: ConstellationRecord, id = "run-1", spawn = true) => {
  const loop = loopOf(record.graph, L)!;

  const decision = decideConstellationJournal(
    record,
    {
      type: "loopCheckStarted",
      taskId: L,
      round: loop.round,
      run: { id, basis: { attempts: roundBasis(record.graph, loop), head: HEAD } },
      replaces: currentRound(loop)?.run?.id ?? null,
    },
    ctx()
  );

  if (decision.rejection !== null) return record;
  const recorded = foldDecision(record, decision.events);

  return spawn
    ? foldDecision(
        recorded,
        decideConstellationJournal(
          recorded,
          { type: "loopCheckSpawned", taskId: L, round: loop.round, runId: id, process: PROCESS },
          ctx()
        ).events
      )
    : recorded;
};

/** A reading as the runner commits it: a command that ran is read by a recorded run. */
const journal = (record: ConstellationRecord, reading: typeof LoopReading.Type, n?: number) => {
  const at = exitedWith(reading) ? started(record) : record;
  const loop = loopOf(at.graph, L)!;

  const decision = decideConstellationJournal(
    at,
    {
      type: "loopChecked",
      taskId: L,
      round: n ?? loop.round,
      reading,
      basis: { attempts: roundBasis(at.graph, loop), head: exitedWith(reading) ? HEAD : null },
      runId: exitedWith(reading) ? (currentRound(loop)?.run?.id ?? null) : null,
    },
    ctx()
  );

  return { ...decision, at };
};

const check = (record: ConstellationRecord, reading: typeof LoopReading.Type) => {
  const decision = journal(record, reading);

  if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));

  return foldDecision(decision.at, decision.events);
};

const ran = (exitCode: number | null, summary: string, count: number | null = null) =>
  LoopReading.cases.Command.make({ command: "bun run lint", exitCode, summary, count });

const counted = (count: number | null) =>
  LoopReading.cases.Count.make({ count, breakdown: [], summary: null });

const act = (
  record: ConstellationRecord,
  action: typeof LoopAction.Type,
  binding: Parameters<typeof ctx>[0] = {}
) => apply(record, C.Loop.make({ constellationId: CID, taskId: L, action }), ctx(binding));

const refused = (
  record: ConstellationRecord,
  action: typeof LoopAction.Type,
  binding: Parameters<typeof ctx>[0] = {}
) =>
  decideConstellation(
    record,
    C.Loop.make({ constellationId: CID, taskId: L, action }),
    ctx(binding)
  ).rejection?.findings.map((f) => f.code);

const state = (record: ConstellationRecord, id: TaskId) =>
  projectTask(
    record,
    record.graph.tasks.find((t) => t.id === id)!
  ).state;

const edges = (record: ConstellationRecord) =>
  record.graph.tasks.map((t) => [t.id, t.parent, [...t.deps]]);

const lastNote = (record: ConstellationRecord) =>
  notificationLine(record, record.graph.pendingNotifications.at(-1)!);

const plan = (record: ConstellationRecord, operations: ReadonlyArray<typeof PlanOperation.Type>) =>
  decideConstellation(record, C.Plan.make({ constellationId: CID, operations }), ctx());

const planCodes = (
  record: ConstellationRecord,
  operations: ReadonlyArray<typeof PlanOperation.Type>
) => plan(record, operations).rejection?.findings.map((f) => f.code);

test("a Round gives the Loop's children new Attempts and leaves every edge as it was", () => {
  const start = looped(lint);
  const before = edges(start);
  const one = check(round(start), ran(1, "31 errors", 31));

  expect(loopOf(one.graph, L)).toMatchObject({ round: 2, status: "running" });
  // The same Tasks run again, in the same order: nothing was added and no edge moved.
  expect(edges(one)).toEqual(before);
  expect([state(one, C1), state(one, C2), state(one, L)]).toEqual(["ready", "waiting", "ready"]);

  const two = run(one, C1);
  const attempts = two.graph.attempts.filter((a) => a.taskId === C1);

  expect(attempts.map((a) => [a.round, a.state])).toEqual([
    [1, "accepted"],
    [2, "accepted"],
  ]);
  expect(attempts[1]!.cause).toEqual(AttemptCause.cases.Followup.make({ ref: attempts[0]!.id }));
  expect(state(two, C2)).toBe("ready");
});

test("a command exit condition exits on 0 and tells the Lead what it read against the Round before", () => {
  const one = check(round(looped(lint)), ran(1, "31 errors", 31));

  expect(lastNote(one)).toBe(
    "L: round 2 of 3 started (until `bun run lint` passes). Round 1 read: 31 errors. Its Tasks are ready again: map this round's fix Tasks under L and dispatch."
  );
  expect(state(one, B)).toBe("waiting");

  const two = check(round(one), ran(1, "12 errors", 12));
  expect(statusOutline(two)).toContain("Round 2 read: 12 errors · was 31 · checked after C2");

  const done = check(round(two), ran(0, "0 errors", 0));

  expect(loopOf(done.graph, L)).toMatchObject({ round: 3, status: "exited" });
  expect([state(done, L), state(done, B)]).toEqual(["done", "ready"]);
  expect(lastNote(done)).toBe(
    "L: exit condition met after round 3 (until `bun run lint` passes). Round 3 read: 0 errors · was 12. The Loop is done."
  );
});

test("a count exit condition exits once the count is within its bound", () => {
  const one = check(round(looped(noHigh)), counted(2));

  expect(loopOf(one.graph, L)).toMatchObject({ round: 2, status: "running" });
  expect(lastNote(one)).toContain("until no open vulnerability ≥ High");

  const done = check(round(one), counted(0));
  expect(loopOf(done.graph, L)?.status).toBe("exited");
});

test("a checks exit condition is read from the Round's accepted Claims, with no journal step", () => {
  const start = looped(checks);
  const failing = run(run(start, C1, [reported("lint", 0)]), C2, [reported("recheck", 1)]);
  const first = loopOf(failing.graph, L)!;

  // A failed check is accepted inside this Loop: it is the Round's finding.
  expect(first).toMatchObject({ round: 2, status: "running" });
  expect(first.rounds[0]!.reading).toEqual(
    LoopReading.cases.Checks.make({ claims: 2, checks: 2, failed: ["C2: recheck"] })
  );

  const passing = run(run(failing, C1, [reported("lint", 0)]), C2, [reported("recheck", 0)]);
  expect(loopOf(passing.graph, L)?.status).toBe("exited");
});

test("an Inspector's Accept of a Claim with a failed check keeps a checks Loop running", () => {
  const start = planned([
    loop(checks),
    new TaskDefinition({
      id: C1,
      title: C1,
      brief: "Run C1",
      kind: "task",
      parent: L,
      inspect: { accept: true },
    }),
  ]);

  const { inReview, attempt } = claimedOn(start, C1, [reported("lint", 1)]);
  const inspection = inReview.graph.attempts.at(-1)!.inspection!;

  const accepted = apply(
    inReview,
    C.Inspect.make({
      constellationId: CID,
      attemptId: attempt.id,
      inspectionId: inspection.id,
      verdict: "approve",
      reason: "Reads right.",
    }),
    ctx({
      binding: { kind: "session", sessionId: inspection.sessionId },
      inspectorMerge: { refusal: null },
    })
  );

  expect(accepted.graph.attempts.at(-1)).toMatchObject({
    state: "accepted",
    failedChecks: ["lint"],
  });
  expect(loopOf(accepted.graph, L)).toMatchObject({ status: "running", round: 2 });
  expect(loopOf(accepted.graph, L)!.rounds[0]).toMatchObject({
    met: false,
    reading: { failed: ["C1: lint"] },
  });
});

test("a Round whose Claims report no check never exits a checks Loop", () => {
  const one = round(looped(checks, 1));

  expect(loopOf(one.graph, L)).toMatchObject({ status: "capped" });
  expect(statusOutline(one)).toContain("Round 1 read: no checks reported");
});

test("outside a checks Loop a failed verified receipt still refuses the Accept", () => {
  const start = looped(lint);
  const attempt = draft(C1, "v1", SessionId.make("v"));

  const started = apply(
    start,
    C.Dispatch.make({
      constellationId: CID,
      tasks: [
        {
          taskId: C1,
          worker: WorkerPlacement.cases.Existing.make({ sessionId: attempt.sessionId }),
        },
      ],
    }),
    ctx({ attempts: [attempt] })
  );

  const claim = new Claim({
    branch: attempt.branch,
    head: "h",
    commits: ["h"],
    receipts: [reported("lint", 1)],
    notDone: [],
    followups: [],
    questions: [],
    outsideArea: [],
    decisions: [],
    summary: "",
  });

  const inReview = apply(
    started,
    C.WorkerClaim.make({ constellationId: CID, attemptId: attempt.id, claim }),
    ctx({
      binding: { kind: "session", sessionId: attempt.sessionId },
      claimProbe: { dirtyPaths: [], branch: attempt.branch, head: "h" },
    })
  );

  const accepted = apply(
    inReview,
    C.Review.make({
      constellationId: CID,
      attemptId: attempt.id,
      revision: inReview.graph.attempts.at(-1)!.revision,
      action: ReviewAction.cases.Accept.make({ mergedHead: "h", receipts: [] }),
    })
  );

  // A command Loop does not read Claims: nothing is recorded as a failed check.
  expect(accepted.graph.attempts.at(-1)!.failedChecks).toEqual([]);
});

test("at its cap the Loop stops for the Lead, never the user, and a raised cap runs another Round", () => {
  const capped = check(round(looped(lint, 1)), ran(1, "31 errors", 31));

  expect(loopOf(capped.graph, L)).toMatchObject({ round: 1, status: "capped" });
  expect([state(capped, L), state(capped, B), state(capped, C1)]).toEqual([
    "blocked",
    "waiting",
    "done",
  ]);
  expect(lastNote(capped)).toBe(
    "L: cap reached. Stopped after round 1 of 1. Round 1 read: 31 errors. Raise its cap or end it with loop; hand it up if the user should decide."
  );
  expect(attentionOf(capped)).toEqual([]);
  expect(refused(capped, LoopAction.cases.RaiseCap.make({ cap: 1 }))).toEqual(["E-LOOP-CAP"]);

  const raised = act(capped, LoopAction.cases.RaiseCap.make({ cap: 2 }));

  expect(loopOf(raised.graph, L)).toMatchObject({ round: 2, cap: 2, status: "running" });
  expect(raised.graph.tasks.find((t) => t.id === L)?.loop?.cap).toBe(2);
  expect(state(raised, C1)).toBe("ready");
});

test("only the Lead hands a stopped Loop up, and then it waits on the user", () => {
  const capped = check(round(looped(lint, 1)), ran(1, "31 errors", 31));
  const lead = { binding: { kind: "session" as const, sessionId: LEAD } };
  const handUp = LoopAction.cases.HandUp.make({ reason: "Two rounds left 31 errors." });

  expect(refused(capped, handUp)).toEqual(["E-AUTHORITY"]);
  expect(refused(looped(lint), handUp, lead)).toEqual(["E-LOOP-STATE"]);

  const handed = act(capped, handUp, lead);

  expect(attentionOf(handed).map((a) => [a.title, a.body])).toEqual([
    ["L's loop needs your decision", "Two rounds left 31 errors."],
  ]);
  // Raising the cap answers the hand-up: the Loop runs again and no longer waits on the user.
  expect(attentionOf(act(handed, LoopAction.cases.RaiseCap.make({ cap: 2 })))).toEqual([]);
});

test("ending a Loop starts no new Round and it then reads as a plain parent", () => {
  const one = check(round(looped(lint)), ran(1, "31 errors", 31));
  const midRound = run(one, C1);
  const ended = act(midRound, LoopAction.cases.End.make({ reason: "Good enough." }));

  expect(loopOf(ended.graph, L)).toMatchObject({ round: 2, status: "ended", endedBy: "user" });
  // C2 keeps its Round 1 acceptance, so the Loop and what waits on it are done.
  expect([state(ended, C2), state(ended, L), state(ended, B)]).toEqual(["done", "done", "ready"]);
  expect(journal(ended, ran(0, "", 0)).rejection?.findings[0]?.code).toBe("E-LOOP-CHECK");
  expect(refused(ended, LoopAction.cases.End.make({ reason: null }))).toEqual(["E-LOOP-STATE"]);
});

test("a check the Daemon could not run stops the Loop until the Lead rechecks it", () => {
  const stopped = check(round(looped(lint)), ran(null, "workspace is not trusted on this host"));

  expect(loopOf(stopped.graph, L)).toMatchObject({ round: 1, status: "unchecked" });
  expect(state(stopped, L)).toBe("blocked");
  expect(lastNote(stopped)).toBe(
    "L: its check did not run after round 1. Round 1 read: not run: workspace is not trusted on this host. Fix the cause and recheck it with loop, or end it; hand it up if the user should decide."
  );
  expect(checkDue(stopped.graph, loopOf(stopped.graph, L)!)).toBe(false);

  const again = act(stopped, LoopAction.cases.Recheck.make({}));

  expect(loopOf(again.graph, L)).toMatchObject({ round: 1, status: "running" });
  expect(checkDue(again.graph, loopOf(again.graph, L)!)).toBe(true);
  expect(loopOf(check(again, ran(0, "", 0)).graph, L)?.status).toBe("exited");
  expect(loopOf(check(round(looped(noHigh)), counted(null)).graph, L)?.status).toBe("unchecked");
});

test("the journal takes one reading per complete Round, of the Loop's own condition", () => {
  const start = looped(lint);
  const complete = round(start);
  const code = (decision: ReturnType<typeof journal>) => decision.rejection?.findings[0]?.code;

  expect(code(journal(run(start, C1), ran(0, "")))).toBe("E-LOOP-CHECK");
  expect(code(journal(complete, counted(0)))).toBe("E-LOOP-CHECK");
  expect(code(journal(complete, ran(0, ""), 2))).toBe("E-LOOP-CHECK");
  expect(
    code(
      journal(
        complete,
        LoopReading.cases.Command.make({ command: "true", exitCode: 0, summary: "" })
      )
    )
  ).toBe("E-LOOP-CHECK");
  expect(code(journal(check(complete, ran(1, "")), ran(0, ""), 1))).toBe("E-LOOP-CHECK");
});

test("a run's reading is refused once a fix Task was accepted in its Round, and a new run reads it", () => {
  const before = started(round(looped(lint)));
  const loop = loopOf(before.graph, L)!;
  const old = { attempts: roundBasis(before.graph, loop), head: HEAD };

  const mapped = foldDecision(
    before,
    plan(before, [PlanOperation.cases.Add.make({ task: child(F1, L) })]).events
  );

  const fixed = run(mapped, F1);

  const read = (record: ConstellationRecord, basis: typeof old, runId: string) =>
    decideConstellationJournal(
      record,
      { type: "loopChecked", taskId: L, round: 1, reading: ran(0, "", 0), basis, runId },
      ctx()
    );

  // The command passed on the checkout as it was before the fix Task's merge.
  const refused = read(fixed, old, "run-1").rejection?.findings[0];

  expect(refused?.code).toBe("E-LOOP-CHECK");
  expect(refused?.message).toContain("accepted Attempts changed");
  expect(loopOf(fixed.graph, L)).toMatchObject({ status: "running", round: 1 });

  const again = started(fixed, "run-2");
  const now = { attempts: roundBasis(again.graph, loopOf(again.graph, L)!), head: HEAD };

  expect(currentRound(loopOf(again.graph, L)!)?.run?.id).toBe("run-2");
  // The replaced run reads nothing, on any basis; the run of the Round as it stands does.
  expect(read(again, now, "run-1").rejection?.findings[0]?.code).toBe("E-LOOP-CHECK");
  expect(read(again, { ...now, head: "moved" }, "run-2").rejection?.findings[0]?.code).toBe(
    "E-LOOP-CHECK"
  );
  expect(foldDecision(again, read(again, now, "run-2").events).graph.loops[0]?.status).toBe(
    "exited"
  );
});

test("a fix Task mapped inside a started Loop belongs to that one Round", () => {
  const one = check(round(looped(lint)), ran(1, "31 errors", 31));

  const mapped = foldDecision(
    one,
    plan(one, [PlanOperation.cases.Add.make({ task: child(F1, L) })]).events
  );

  expect(mapped.graph.tasks.find((t) => t.id === F1)?.round).toBe(2);
  expect(statusOutline(mapped)).toContain("F1 · F1 · task · ready · task revision 0 · round 2");

  // Round 2 is not complete until its fix Task is accepted too.
  const rest = round(mapped);
  expect(checkDue(rest.graph, loopOf(rest.graph, L)!)).toBe(false);

  const three = check(run(rest, F1), ran(1, "4 errors", 4));

  // Round 3 runs the fixed children again; the fix Task stays done in its own Round.
  expect([state(three, C1), state(three, F1)]).toEqual(["ready", "done"]);
  expect(checkDue(round(three).graph, loopOf(three.graph, L)!)).toBe(true);
});

test("a plan cannot declare an empty or nested Loop, or redefine one whose Rounds began", () => {
  const start = looped(lint);
  const add = (definition: TaskDefinition) => PlanOperation.cases.Add.make({ task: definition });

  const inner = new TaskDefinition({
    id: TaskId.make("N"),
    title: "N",
    brief: "Run N",
    deps: [],
    kind: "task",
    parent: L,
    loop: { until: checks, cap: 2 },
  });

  expect(planCodes(planned([]), [add(loop(lint))])).toEqual(["E-LOOP-EMPTY"]);
  expect(planCodes(start, [add(inner), add(child(TaskId.make("N1"), inner.id))])).toEqual([
    "E-LOOP-NESTED",
    "E-LOOP-NESTED",
  ]);

  const begun = run(start, C1);

  const edit = (id: TaskId, patch: (typeof PlanOperation.cases.Edit.Type)["task"]) =>
    PlanOperation.cases.Edit.make({
      taskId: id,
      revision: begun.graph.tasks.find((t) => t.id === id)!.revision,
      task: patch,
    });

  expect(planCodes(begun, [edit(L, { loop: { until: checks, cap: 3 } })])).toEqual([
    "E-LOOP-STARTED",
  ]);
  expect(planCodes(begun, [edit(L, { loop: null })])).toEqual(["E-LOOP-STARTED"]);
  expect(planCodes(begun, [edit(C2, { parent: null })])).toEqual(["E-LOOP-MOVE"]);
  // Any other edit of a started Loop is still an ordinary edit.
  expect(planCodes(begun, [edit(L, { title: "Lint" })])).toBeUndefined();

  const capped = check(round(looped(lint, 1)), ran(1, "", null));
  expect(planCodes(capped, [add(child(F1, L))])).toEqual(["E-LOOP-CLOSED"]);
});

test("a run is recorded before its process: until the process is, the run reads nothing", () => {
  const complete = round(looped(lint));
  const recorded = started(complete, "run-1", false);
  const loop = loopOf(recorded.graph, L)!;
  const basis = { attempts: roundBasis(recorded.graph, loop), head: HEAD };

  const input = (type: "loopCheckSpawned" | "loopCheckSettled", runId: string) =>
    type === "loopCheckSpawned"
      ? ({ type, taskId: L, round: 1, runId, process: PROCESS } as const)
      : ({ type, taskId: L, round: 1, runId, outcome: "orphaned" } as const);

  const code = (record: ConstellationRecord, ...of: Parameters<typeof input>) =>
    decideConstellationJournal(record, input(...of), ctx()).rejection?.findings[0]?.code ?? null;

  const read = (record: ConstellationRecord) =>
    decideConstellationJournal(
      record,
      { type: "loopChecked", taskId: L, round: 1, reading: ran(0, ""), basis, runId: "run-1" },
      ctx()
    );

  // Recorded with nothing spawned: an exit code can't be this run's.
  expect(currentRound(loop)?.run).toEqual({ id: "run-1", basis, process: null });
  expect(read(recorded).rejection?.findings[0]?.message).toContain(
    "the reading is not of the run recorded for it"
  );
  // A process is recorded for the run that waits for one, once.
  expect(code(recorded, "loopCheckSpawned", "another-run")).toBe("E-LOOP-CHECK");
  const spawned = started(complete);

  expect(currentRound(loopOf(spawned.graph, L)!)?.run?.process).toEqual(PROCESS);
  expect(code(spawned, "loopCheckSpawned", "run-1")).toBe("E-LOOP-CHECK");
  expect(read(spawned).rejection).toBeNull();
});

test("a check that did not run keeps the recorded run, and a recheck waits until it is settled", () => {
  // A run is recorded with its process; the check then reads as not run and names no run.
  const stopped = check(
    started(round(looped(lint))),
    ran(null, "an earlier run of it could not be confirmed ended")
  );

  expect(loopOf(stopped.graph, L)).toMatchObject({ status: "unchecked" });
  expect(currentRound(loopOf(stopped.graph, L)!)?.run).toMatchObject({
    id: "run-1",
    process: PROCESS,
  });

  // A recheck would start a second command beside it: refused, and it says why.
  const beside = decideConstellation(
    stopped,
    C.Loop.make({ constellationId: CID, taskId: L, action: LoopAction.cases.Recheck.make({}) }),
    ctx()
  ).rejection?.findings[0];

  expect(beside).toMatchObject({
    code: "E-LOOP-RUN",
    message:
      "Loop L: an earlier run of its check is still recorded and could not be confirmed ended, so a recheck would run beside it",
  });

  const settled = foldDecision(
    stopped,
    decideConstellationJournal(
      stopped,
      { type: "loopCheckSettled", taskId: L, round: 1, runId: "run-1", outcome: "ended" },
      ctx()
    ).events
  );

  expect(currentRound(loopOf(settled.graph, L)!)?.run).toBeNull();
  expect(loopOf(act(settled, LoopAction.cases.Recheck.make({})).graph, L)).toMatchObject({
    status: "running",
  });
  // The reading that names a run is still that run's end.
  expect(currentRound(loopOf(check(round(looped(lint)), ran(1, "")).graph, L)!)?.run).toBeNull();
});

test("a recorded run is settled in any Loop status, once, and then reads nothing", () => {
  const spawned = started(round(looped(lint)));

  const settle = (record: ConstellationRecord) =>
    decideConstellationJournal(
      record,
      { type: "loopCheckSettled", taskId: L, round: 1, runId: "run-1", outcome: "ended" },
      ctx()
    );

  // The Lead ends the Loop while its check runs: the run stays recorded, to be settled.
  const ended = apply(
    spawned,
    C.Loop.make({
      constellationId: CID,
      taskId: L,
      action: LoopAction.cases.End.make({ reason: "Not worth another round." }),
    }),
    ctx({ binding: { kind: "session", sessionId: LEAD } })
  );

  expect(loopOf(ended.graph, L)).toMatchObject({ status: "ended" });
  expect(loopOf(ended.graph, L)?.rounds[0]?.run?.id).toBe("run-1");

  // Nothing was signalled for a run with no process, and a run with one was never "unspawned".
  const outcomes = (record: ConstellationRecord) =>
    (["unspawned", "orphaned", "ended"] as const).filter(
      (outcome) =>
        decideConstellationJournal(
          record,
          { type: "loopCheckSettled", taskId: L, round: 1, runId: "run-1", outcome },
          ctx()
        ).rejection === null
    );

  expect(outcomes(ended)).toEqual(["orphaned", "ended"]);
  expect(outcomes(started(round(looped(lint)), "run-1", false))).toEqual(["unspawned"]);

  const settled = foldDecision(ended, settle(ended).events);

  expect(loopOf(settled.graph, L)?.rounds[0]?.run).toBeNull();
  expect(settle(settled).rejection?.findings[0]?.code).toBe("E-LOOP-CHECK");
});
