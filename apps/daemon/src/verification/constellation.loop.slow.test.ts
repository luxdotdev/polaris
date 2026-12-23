import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AttemptCause,
  AttemptId,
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
  type DomainEvent,
} from "@polaris/protocol";
import { Predicate } from "effect";
import fc from "fast-check";
import { decideConstellationJournal } from "../constellation/journal.ts";
import { decideConstellation } from "../engine/constellation.ts";
import {
  C,
  CID,
  HOST,
  LEAD,
  WS,
  ctx,
  draft,
  foldDecision,
} from "../engine/constellation.testing.ts";
import { graphEvent, type ConstellationRecord } from "../store/constellation.ts";
import {
  referenceLoop,
  referenceRoundComplete,
  referenceRoundIds,
  referenceRun,
  referenceTighter,
} from "./constellation.loopReference.testing.ts";
import {
  emptyReference,
  foldReference,
  latest,
  observeFold,
  observeReference,
  type RefBar,
  type Reference,
  type RefLoop,
} from "./constellation.reference.testing.ts";
import { pbtAssert, pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";

const L = TaskId.make("L");

const C1 = TaskId.make("C1");

const C2 = TaskId.make("C2");

const F = TaskId.make("F");

const G = TaskId.make("G");

const TASKS = [C1, C2, F] as const;

const COMMAND = "bun run lint";

type Kind = "command" | "checks" | "count";

type Decision = ReturnType<typeof decideConstellation>;

/** What a step must do: refuse with a code ("any": some refusal), or commit and tell the Lead. */
interface Expected {
  readonly code: string | null;
  /** The Loop notice the Lead hears; undefined when the step does not say. */
  readonly heard?: string | null;
  readonly status?: RefLoop["status"];
  readonly round?: number;
}

interface Step {
  readonly decide: (record: ConstellationRecord) => Decision;
  /** Null: a Task step, whose guard the reference fold and the comparison cover. */
  readonly expected: Expected | null;
}

const worker = (taskId: TaskId) => SessionId.make(`worker-${taskId}`);

const child = (id: TaskId, deps: ReadonlyArray<TaskId> = []) =>
  new TaskDefinition({
    id,
    title: id,
    brief: `Run ${id}`,
    deps: [...deps],
    kind: "task",
    parent: L,
  });

const OPEN: ReadonlySet<RefLoop["status"]> = new Set(["running", "capped", "unchecked"]);

const due = (ref: Reference, loop: RefLoop) =>
  loop.status === "running" && !loop.verdicts.has(loop.round) && referenceRoundComplete(ref, loop);

const dispatch = (ref: Reference, taskId: TaskId, index: number): Step => {
  const previous = latest(ref, taskId);

  const attempt = draft(
    taskId,
    `a-${index}`,
    worker(taskId),
    previous === undefined
      ? AttemptCause.cases.Initial.make({})
      : AttemptCause.cases.Followup.make({ ref: AttemptId.make(previous.id) })
  );

  return {
    decide: (record) =>
      decideConstellation(
        record,
        C.Dispatch.make({
          constellationId: CID,
          tasks: [
            { taskId, worker: WorkerPlacement.cases.Existing.make({ sessionId: worker(taskId) }) },
          ],
        }),
        ctx({ attempts: [attempt] })
      ),
    expected: null,
  };
};

const claim = (ref: Reference, taskId: TaskId, index: number, kind: Kind): Step => {
  const attempt = latest(ref, taskId);
  const head = `head-${attempt?.id ?? "none"}`;
  const branch = `polaris/${taskId}`;

  return {
    decide: (record) =>
      decideConstellation(
        record,
        C.WorkerClaim.make({
          constellationId: CID,
          attemptId: AttemptId.make(attempt?.id ?? "missing"),
          claim: new Claim({
            branch,
            head,
            commits: [head],
            // A checks Loop reads these: every third Claim reports a failed check.
            receipts:
              kind === "checks"
                ? [
                    CheckReceipt.cases.Reported.make({
                      label: "check",
                      text: "check",
                      exitCode: index % 3 === 0 ? 1 : 0,
                    }),
                  ]
                : [],
            notDone: [],
            followups: [],
            questions: [],
            outsideArea: [],
            decisions: [],
            summary: "Done.",
          }),
        }),
        ctx({
          binding: { kind: "session", sessionId: worker(taskId) },
          claimProbe: { dirtyPaths: [], branch, head },
        })
      ),
    expected: null,
  };
};

const accept = (ref: Reference, taskId: TaskId): Step => {
  const attempt = latest(ref, taskId);

  return {
    decide: (record) =>
      decideConstellation(
        record,
        C.Review.make({
          constellationId: CID,
          attemptId: AttemptId.make(attempt?.id ?? "missing"),
          revision: attempt?.claimRevision ?? attempt?.revision ?? 0,
          action: ReviewAction.cases.Accept.make({
            mergedHead: attempt?.head ?? "head",
            receipts: [],
          }),
        }),
        ctx()
      ),
    expected: null,
  };
};

/** What follows a reading, from the reference's own Round counter and cap. */
const after = (loop: RefLoop, reading: "met" | "unmet" | "unrun"): Expected => {
  if (reading === "unrun")
    return { code: null, heard: "unchecked", status: "unchecked", round: loop.round };

  if (reading === "met")
    return { code: null, heard: "exited", status: "exited", round: loop.round };

  return loop.round >= loop.cap
    ? { code: null, heard: "capped", status: "capped", round: loop.round }
    : { code: null, heard: "round", status: "running", round: loop.round + 1 };
};

const EXIT: Record<"met" | "unmet" | "unrun", number | null> = { met: 0, unmet: 1, unrun: null };

/** How a reading or a started run is off: its Attempts, its run or its head are not the Round's. */
type Skew = "attempts" | "run" | "head";

const HEAD = "lead-head";

const basis = (ref: Reference, loop: RefLoop, head: string | null, skew?: Skew) => ({
  attempts: [...referenceRoundIds(ref, loop), ...(skew === "attempts" ? ["stale"] : [])].map((id) =>
    AttemptId.make(id)
  ),
  head: skew === "head" ? "moved" : head,
});

const check = (
  ref: Reference,
  kind: Kind,
  reading: "met" | "unmet" | "unrun",
  skew?: Skew
): Step => {
  const loop = ref.loops.get(L)!;
  const ran = reading !== "unrun";
  const recorded = loop.runs.get(loop.round)?.id ?? null;

  const atMost = loop.bar?.atMost ?? 0;

  const read =
    kind === "count"
      ? LoopReading.cases.Count.make({
          count: ran ? atMost + (reading === "met" ? 0 : 1) : null,
          breakdown: [],
          summary: null,
        })
      : LoopReading.cases.Command.make({
          command: COMMAND,
          exitCode: EXIT[reading],
          summary: reading,
        });

  // A command that ran is read by the run recorded for the Round, of the Round as it stands.
  // A count has no run and no head to match.
  const fenced =
    kind === "count"
      ? skew === undefined || skew === "head"
      : skew === undefined && (!ran || referenceRun(ref, loop) !== null);

  return {
    decide: (record) =>
      decideConstellationJournal(
        record,
        {
          type: "loopChecked",
          taskId: L,
          round: loop.round,
          reading: read,
          basis: basis(ref, loop, ran ? HEAD : null, skew),
          runId: skew === "run" ? "another-run" : ran ? recorded : null,
        },
        ctx()
      ),
    // The journal never reads a checks Loop: the fold does, with the Accept.
    expected:
      kind !== "checks" && due(ref, loop) && fenced
        ? after(loop, reading)
        : { code: "E-LOOP-CHECK" },
  };
};

/**
 * The Daemon records a command run before it spawns anything, naming the run it replaces; then
 * (`spawn`) the run's process, before the command runs. Both commits are one step here.
 */
const start = (ref: Reference, kind: Kind, index: number, skew?: Skew, spawn = true): Step => {
  const loop = ref.loops.get(L)!;
  const run = { taskId: L, round: loop.round, runId: `run-${index}` };

  return {
    decide: (record) => {
      const recorded = decideConstellationJournal(
        record,
        {
          type: "loopCheckStarted",
          taskId: L,
          round: loop.round,
          run: { id: run.runId, basis: basis(ref, loop, HEAD, skew) },
          replaces: skew === "run" ? "another-run" : (loop.runs.get(loop.round)?.id ?? null),
        },
        ctx()
      );

      if (recorded.rejection !== null || !spawn) return recorded;

      const spawned = decideConstellationJournal(
        foldDecision(record, recorded.events),
        {
          type: "loopCheckSpawned",
          ...run,
          process: { pid: 4000 + index, pgid: 4000 + index, started: `t${index}`, boot: "b0" },
        },
        ctx()
      );

      return spawned.rejection === null
        ? { events: [...recorded.events, ...spawned.events], rejection: null }
        : spawned;
    },
    expected:
      kind === "command" && due(ref, loop) && skew === undefined
        ? { code: null, status: "running", round: loop.round, heard: null }
        : { code: "E-LOOP-CHECK" },
  };
};

const act = (action: LoopAction, expected: Expected, binding: "user" | "lead" = "user"): Step => ({
  decide: (record) =>
    decideConstellation(
      record,
      C.Loop.make({ constellationId: CID, taskId: L, action }),
      ctx(binding === "lead" ? { binding: { kind: "session", sessionId: LEAD } } : {})
    ),
  expected,
});

const closed: Expected = { code: "E-LOOP-STATE" };

const raiseCap = (loop: RefLoop): Step => {
  const A = LoopAction.cases.RaiseCap.make({ cap: loop.cap + 1 });

  if (!OPEN.has(loop.status)) return act(A, closed);

  return act(
    A,
    loop.status === "capped"
      ? { code: null, status: "running", round: loop.round + 1, heard: "round" }
      : { code: null, status: loop.status, round: loop.round, heard: null }
  );
};

const count = ({ severity, atMost }: RefBar) =>
  ExitCondition.cases.Count.make({
    of: CountSource.cases.OpenVulnerabilities.make({ severity }),
    atMost,
  });

/** The first and only tightening op; its bar comes from the step's index. */
const TIGHTEN = 28;

const BARS: ReadonlyArray<RefBar> = [
  { severity: "high", atMost: 1 },
  { severity: "medium", atMost: 3 },
  { severity: "medium", atMost: 1 },
  { severity: "critical", atMost: 0 },
  { severity: "low", atMost: 0 },
];

const tighten = (loop: RefLoop, index: number): Step => {
  const bar = BARS[index % BARS.length]!;
  const action = LoopAction.cases.Tighten.make({ until: count(bar) });

  if (!OPEN.has(loop.status)) return act(action, closed);

  return act(
    action,
    referenceTighter(loop.bar, bar)
      ? { code: null, status: loop.status, round: loop.round, heard: null }
      : { code: "E-LOOP-LOOSER" }
  );
};

const recheckOf = (loop: RefLoop): Expected => {
  if (loop.status !== "unchecked") return closed;

  return loop.runs.has(loop.round)
    ? { code: "E-LOOP-RUN" }
    : { code: null, status: "running", round: loop.round, heard: null };
};

/** The Lead's and the user's Loop actions, by operation number. */
const ACTIONS = new Map<number, (loop: RefLoop) => Step>([
  [12, raiseCap],
  [
    13,
    (loop) =>
      act(
        LoopAction.cases.End.make({ reason: "Good enough." }),
        OPEN.has(loop.status)
          ? { code: null, status: "ended", round: loop.round, heard: null }
          : closed
      ),
  ],
  [
    14,
    (loop) =>
      act(
        LoopAction.cases.Recheck.make({}),
        // A run nobody settled is still recorded: a recheck would run beside it.
        recheckOf(loop)
      ),
  ],
  [
    15,
    (loop) =>
      act(
        LoopAction.cases.HandUp.make({ reason: "Your call." }),
        loop.status === "capped" || loop.status === "unchecked"
          ? { code: null, status: loop.status, round: loop.round, heard: null }
          : closed,
        "lead"
      ),
  ],
  [16, () => act(LoopAction.cases.HandUp.make({ reason: null }), { code: "E-AUTHORITY" })],
]);

const loopAction = (ref: Reference, op: number): Step => {
  const loop = ref.loops.get(L)!;
  const action = ACTIONS.get(op);

  if (action !== undefined) return action(loop);

  return act(
    LoopAction.cases.RaiseCap.make({ cap: loop.cap }),
    OPEN.has(loop.status) ? { code: "E-LOOP-CAP" } : closed
  );
};

/** A fix Task mapped under the Loop: only a running Loop takes one. */
const mapFix = (ref: Reference): Step => ({
  decide: (record) =>
    decideConstellation(
      record,
      C.Plan.make({
        constellationId: CID,
        operations: [PlanOperation.cases.Add.make({ task: child(F) })],
      }),
      ctx()
    ),
  expected:
    ref.tasks.has(F) || ref.loops.get(L)!.status !== "running" ? { code: "any" } : { code: null },
});

/** Starts a command run on the Round as it stands. */
const START = 19;

/** Records a run and stops there: nothing was spawned, as after a crash between the two. */
const UNSPAWNED = 26;

/** Settles the Round's recorded run unread, as a restart does, in whatever status the Loop is. */
const SETTLE = 27;

const settle = (ref: Reference): Step => {
  const loop = ref.loops.get(L)!;
  const run = loop.runs.get(loop.round);

  return {
    decide: (record) =>
      decideConstellationJournal(
        record,
        {
          type: "loopCheckSettled",
          taskId: L,
          round: loop.round,
          runId: run?.id ?? "no-run",
          outcome: run?.spawned === true ? "ended" : "unspawned",
        },
        ctx()
      ),
    expected:
      run === undefined
        ? { code: "E-LOOP-CHECK" }
        : { code: null, status: loop.status, round: loop.round, heard: null },
  };
};

/** A start or a met reading that is not of the Round as it stands: always refused. */
const skewed = (ref: Reference, kind: Kind, index: number, op: number): Step => {
  const skew = (["attempts", "run", "head"] as const)[(op - START - 1) % 3]!;

  return op - START > 3 || skew === "head"
    ? check(ref, kind, "met", skew)
    : start(ref, kind, index, skew);
};

const step = (ref: Reference, op: number, index: number, kind: Kind): Step => {
  if (op < 3) return dispatch(ref, TASKS[op]!, index);

  if (op < 6) return claim(ref, TASKS[op - 3]!, index, kind);

  if (op < 9) return accept(ref, TASKS[op - 6]!);

  if (op < 12) return check(ref, kind, (["met", "unmet", "unrun"] as const)[op - 9]!);

  if (op === START) return start(ref, kind, index);

  if (op === UNSPAWNED) return start(ref, kind, index, undefined, false);

  if (op === SETTLE) return settle(ref);

  if (op === TIGHTEN) return tighten(ref.loops.get(L)!, index);

  if (op > START) return skewed(ref, kind, index, op);

  return op === 17 ? mapFix(ref) : loopAction(ref, op);
};

/** The Loop notices a decision queued for the Lead, by outcome. */
const heard = (events: ReadonlyArray<DomainEvent>) =>
  events.flatMap((domain) => {
    const event = graphEvent(domain);

    return event !== null &&
      Predicate.isTagged(event, "NotificationQueued") &&
      Predicate.isTagged(event.notification.item, "Loop")
      ? [event.notification.item.outcome]
      : [];
  });

const edges = (record: ConstellationRecord) =>
  record.graph.tasks.map((t) => [t.id, t.parent, [...t.deps], t.canceled]);

let traceIndex = 0;

/** A refusal commits nothing; a Task step may be refused by rules this model leaves out. */
const refused = (input: Step, decision: ReturnType<Step["decide"]>, label: string) => {
  const codes = decision.rejection?.findings.map((f) => f.code) ?? [];

  expect(decision.events, label).toEqual([]);

  if (input.expected === null) return;
  const { code } = input.expected;

  expect(code, label).not.toBeNull();

  if (code !== null && code !== "any") expect(codes, label).toEqual([code]);
};

/** What the step said would follow: the Loop's status and Round, and what the Lead hears. */
const followed = (
  expected: Expected | null,
  loop: RefLoop,
  events: ReadonlyArray<DomainEvent>,
  label: string
) => {
  if (expected === null) return;
  expect(expected.code, label).toBeNull();

  if (expected.status !== undefined)
    expect<ReadonlyArray<unknown>>([loop.status, loop.round], label).toEqual([
      expected.status,
      expected.round,
    ]);

  if (expected.heard !== undefined)
    expect<ReadonlyArray<string>>(heard(events), label).toEqual(
      expected.heard === null ? [] : [expected.heard]
    );
};

/** What holds after every committed step, whatever it was. */
const holds = (record: ConstellationRecord, ref: Reference, kind: Kind, label: string) => {
  const loop = ref.loops.get(L)!;

  expect(observeFold(record), label).toEqual(observeReference(ref));
  expect(loop.round, label).toBeLessThanOrEqual(loop.cap);

  // A checks Loop is read in the commit that completes its Round, never left due.
  if (kind === "checks") expect(due(ref, loop), label).toBe(false);

  // The Gate behind the Loop opens only once the Loop exited, or ended with its Tasks done.
  if (record.promoted.has(G)) expect(["exited", "ended"], label).toContain(loop.status);
};

const reached = (record: ConstellationRecord, ref: Reference, seen: Set<string>) => {
  const loop = ref.loops.get(L)!;

  seen.add(loop.status);

  if (loop.bar?.severity === "low") seen.add("tightened");

  if (record.promoted.has(G)) seen.add("gate");

  if (ref.tasks.get(F)?.round != null) seen.add("fix");

  if (loop.round > 1 && referenceLoop(ref, C1)?.taskId === L) seen.add("round");
};

const writeTrace = (
  batches: ReadonlyArray<{ hostId: string; events: ReadonlyArray<DomainEvent> }>
) => {
  if (process.env.POLARIS_TRACE_DIR === undefined) return;
  mkdirSync(process.env.POLARIS_TRACE_DIR, { recursive: true });
  writeFileSync(
    join(process.env.POLARIS_TRACE_DIR, `constellation-loop-${traceIndex++}.json`),
    JSON.stringify({ version: 1, ownerHostId: HOST, batches })
  );
};

const UNTIL: Record<Kind, ExitCondition> = {
  command: ExitCondition.cases.Command.make({ command: COMMAND }),
  checks: ExitCondition.cases.Checks.make({}),
  count: count({ severity: "high", atMost: 3 }),
};

const planned = (kind: Kind, cap: number) => {
  const until = UNTIL[kind];

  return decideConstellation(
    undefined,
    C.Plan.make({
      constellationId: CID,
      start: { name: "loop", workspaceId: WS, leadSessionId: LEAD },
      operations: [
        new TaskDefinition({ id: L, title: "L", brief: "", kind: "task", loop: { until, cap } }),
        child(C1),
        child(C2, [C1]),
        new TaskDefinition({ id: G, title: "G", brief: "Gate", deps: [L], kind: "gate" }),
      ].map((task) => PlanOperation.cases.Add.make({ task })),
    }),
    ctx()
  );
};

const run = (operations: ReadonlyArray<number>, kind: Kind, cap = 2) => {
  const first = planned(kind, cap);
  let record: ConstellationRecord = foldDecision(undefined, first.events);
  const ref = emptyReference();
  foldReference(ref, first.events);
  const batches = [{ hostId: String(HOST), events: first.events }];
  const seen = new Set<string>();

  for (const [index, op] of operations.entries()) {
    const input = step(ref, op, index, kind);
    const before = edges(record);
    const decision = input.decide(record);
    const label = JSON.stringify({ op, index, kind });

    if (decision.rejection !== null) {
      refused(input, decision, label);
      continue;
    }

    record = foldDecision(record, decision.events);
    // The reference throws when the log does something a Loop may not.
    foldReference(ref, decision.events);

    if (decision.events.length > 0) batches.push({ hostId: HOST, events: decision.events });

    holds(record, ref, kind, label);
    followed(input.expected, ref.loops.get(L)!, decision.events, label);

    // A Round moves no edge: only a plan adds a Task, and nothing here edits one.
    if (op !== 17) expect(edges(record), label).toEqual(before);
    reached(record, ref, seen);
  }

  writeTrace(batches);

  return seen;
};

const RUNS = pbtRuns(100);

test.each(["command", "checks", "count"] as const)(
  "Loop sequences (%s): the real decider and fold agree with independent Round guards and what the Lead hears",
  (kind) => {
    pbtAssert(
      import.meta.path,
      fc.property(
        fc.array(fc.integer({ min: 0, max: TIGHTEN }), { minLength: 30, maxLength: 120 }),
        (operations) => {
          run(operations, kind);
        }
      ),
      { numRuns: RUNS, ...pbtSeed() }
    );
  },
  pbtTimeout(RUNS, 100)
);

const ROUND = [0, 3, 6, 1, 4, 7];

/** The Daemon's record of a started command run: a reading with an exit code names it. */
const RUN = 19;

test("the model reaches every way a Loop stops, a later Round and a fix Task", () => {
  // Not run, handed up, rechecked unmet; Round 2 with a fix Task hits the cap; raised; exits.
  const exited = run(
    [...ROUND, 11, 15, 14, RUN, 10, 17, ...ROUND, 2, 5, 8, RUN, 10, 15, 12, ...ROUND, RUN, 9],
    "command"
  );

  // The Gate behind the Loop opens with the exit.
  expect([...exited].sort()).toEqual([
    "capped",
    "exited",
    "fix",
    "gate",
    "round",
    "running",
    "unchecked",
  ]);
  // An ended Loop is a plain Parent: its Tasks' last acceptances open the Gate.
  expect([...run([...ROUND, RUN, 10, 13, 9, 12], "command")].sort()).toEqual([
    "ended",
    "gate",
    "round",
    "running",
  ]);
  // Claims 3 and 4 pass their checks, so the first Round exits a checks Loop with its Accept.
  expect([...run([0, 3, 6, 1, 4, 7], "checks")].sort()).toEqual(["exited", "gate", "running"]);
  expect([...run([0, 0, 0, 3, 6, 1, 4, 7, 0, 3, 6, 1, 4, 7], "checks", 1)]).toContain("capped");
});

test("a reading with no recorded run, or of a Round that gained an accepted fix Task, is refused", () => {
  // No run recorded: an exit code alone reads nothing, and the Loop keeps waiting.
  expect([...run([...ROUND, 9], "command")].sort()).toEqual(["running"]);
  // A run starts; a fix Task is mapped and accepted in the Round; the old run's reading is stale.
  const stale = [...ROUND, RUN, 17, 2, 5, 8];

  expect([...run([...stale, 9], "command")].sort()).toEqual(["fix", "running"]);
  // The run started after the fix was accepted reads the Round as it stands.
  expect([...run([...stale, RUN, 9], "command")]).toContain("exited");
});

test("a run recorded with nothing spawned reads nothing, and a settled run is over", () => {
  // Recorded, no process: an exit code naming it is refused, and the Loop keeps waiting.
  expect([...run([...ROUND, UNSPAWNED, 9], "command")].sort()).toEqual(["running"]);
  // The next run replaces it, is spawned, and reads the Round.
  expect([...run([...ROUND, UNSPAWNED, RUN, 9], "command")]).toContain("exited");
  // A settled run reads nothing either; an ended Loop's run is settled all the same.
  expect([...run([...ROUND, RUN, SETTLE, 9], "command")].sort()).toEqual(["running"]);
  expect([...run([...ROUND, RUN, 13, SETTLE, SETTLE], "command")].sort()).toEqual([
    "ended",
    "gate",
    "running",
  ]);
});

test("a check that did not run keeps the run nobody settled, and a recheck waits for its settlement", () => {
  // A run is recorded; the check reads as not run. The recheck (14) is refused beside the run,
  // the settlement (27) finds it still recorded, and the recheck after it runs the Round again.
  const kept = [...ROUND, RUN, 11, 14, SETTLE, 14];

  expect([...run(kept, "command")].sort()).toEqual(["running", "unchecked"]);
  expect([...run([...kept, RUN, 9], "command")]).toContain("exited");
});

test("the model tightens a running and a capped count Loop, and refuses a looser bar", () => {
  // The bar is the step's index: 6 gives Medium 3, 8 Critical 0 (refused), 9 Low 0.
  const tightened = run([...ROUND, 28, 28, 28, 28, 10, ...ROUND, 9], "count");

  expect([...tightened].sort()).toEqual(["exited", "gate", "round", "running", "tightened"]);
  const stopped = run([...ROUND, 10, 28, 28, 28], "count", 1);

  expect(["capped", "tightened"].filter((seen) => !stopped.has(seen))).toEqual([]);
});
