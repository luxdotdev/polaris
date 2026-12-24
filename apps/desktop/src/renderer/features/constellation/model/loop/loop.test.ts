import { describe, expect, test } from "bun:test";
import {
  Attempt,
  type AttemptState,
  ConstellationId,
  CountSource,
  DomainEvent,
  ExitCondition,
  Loop,
  LoopReading,
  LoopRound,
  Task,
  TaskId,
  VulnerabilityId,
} from "@polaris/protocol";
import { attempt, constellationOf, task } from "../../preview/graph.ts";
import { loopCappedRecord, loopExitedRecord, loopRunningRecord } from "../../preview/loops.ts";
import { plainFacts } from "../facts.ts";
import { applyEnvelopes, merged, startedRecord } from "../fold.ts";
import { railKey } from "../keys.ts";
import { buildRail, DEFAULT_RAIL, parentFold, type ParentRow, type RailRow } from "../rail.ts";
import type { TaskRow } from "../task.ts";
import type { ConstellationRecord } from "../types.ts";
import { leadDismissedOf, loopView, readingView } from "./view.ts";

const E = DomainEvent.cases;

const L1 = TaskId.make("L1");

const fold = (record: ConstellationRecord, events: ReadonlyArray<DomainEvent>) =>
  applyEnvelopes(
    { listed: new Map(), byId: new Map([[record.constellation.id, record]]) },
    events.map((event, n) => ({ sequence: 500 + n, occurredAt: "2026-12-04T16:28:00Z", event }))
  ).byId.get(record.constellation.id)!;

const base = (record: ConstellationRecord, round: number) => ({
  constellationId: record.constellation.id,
  revision: record.constellation.revision + 1,
  taskId: L1,
  round,
  at: "2026-12-04T16:28:00Z",
});

const rail = (
  record: ConstellationRecord,
  rounds?: ReadonlyMap<string, number>,
  open: ReadonlyArray<string> = []
) =>
  buildRail(record, plainFacts(), {
    ...DEFAULT_RAIL,
    rounds: rounds ?? new Map(),
    folds: new Map(open.map((id) => [parentFold(id), true])),
  });

const taskRows = (rows: ReadonlyArray<RailRow>) =>
  rows.filter((r): r is TaskRow => r.kind === "task");

const LINT = ExitCondition.cases.Command.make({ command: "bun run lint" });

const round = (n: number, reading: LoopReading | null) =>
  new LoopRound({
    round: n,
    startedAt: `2026-12-04T1${4 + n}:00:00Z`,
    reading,
    met: reading === null ? null : false,
    checkedAt: reading === null ? null : `2026-12-04T1${4 + n}:30:00Z`,
    after: null,
  });

/** L1 → P → T and P → F2 (Round 2's fix Task), in Round 2: T was accepted in Round 1. */
const nestedRecord = () => {
  const tried = (taskId: string, state: AttemptState, n: number) =>
    new Attempt(merged(attempt({ taskId, state, minutes: 60 - n * 20, n }), { round: n }));

  const errors = LoopReading.cases.Command.make({
    command: "bun run lint",
    exitCode: 1,
    summary: "3 errors",
    count: 3,
  });

  const loop = new Loop({
    taskId: L1,
    until: LINT,
    cap: 4,
    round: 2,
    status: "running",
    rounds: [round(1, errors), round(2, null)],
    endedBy: null,
    endedReason: null,
    handedUpAt: null,
    handedUpReason: null,
  });

  const declared = { loop: { until: LINT, cap: 4 } };

  return startedRecord(
    constellationOf({
      tasks: [
        new Task(merged(task({ id: "L1", title: "Lint until clean" }), declared)),
        task({ id: "P", title: "Lint the jobs", parent: "L1" }),
        task({ id: "T", title: "Fix jobs/", parent: "P" }),
        new Task(merged(task({ id: "F2", title: "Fix the queue", parent: "P" }), { round: 2 })),
      ],
      attempts: [tried("T", "accepted", 1), tried("T", "working", 2), tried("F2", "working", 2)],
      loops: [loop],
    }),
    10
  );
};

const loopRow = (rows: ReadonlyArray<RailRow>) => {
  const row = rows.find((r): r is ParentRow => r.kind === "parent" && r.task.id === "L1");

  if (row?.loop == null) throw new Error("L1 is a Loop row");

  return { ...row, loop: row.loop };
};

/** The Loop's rows after its header, until the rail leaves it. */
const children = (rows: ReadonlyArray<RailRow>) => {
  const at = rows.findIndex((r) => r.key === "parent:L1");
  const depth = loopRow(rows).tree.depth;
  const end = rows.findIndex((r, n) => n > at && (r.kind !== "task" || r.tree.depth <= depth));

  return rows.slice(at + 1, end).filter((r): r is TaskRow => r.kind === "task");
};

/** The running fixture's Loop with a cap of 50 Rounds. */
const running50 = () => {
  const loop = loopRunningRecord().constellation.loops?.[0];

  if (loop === undefined) throw new Error("the fixture has a Loop");

  return merged(loop, { cap: 50 });
};

const states = (rows: ReadonlyArray<TaskRow>) =>
  Object.fromEntries(rows.map((r) => [r.task.id, r.projection.state]));

describe("the Loop fold", () => {
  test("a check that held and the exit end the Loop in its Round, with that reading", () => {
    const running = loopRunningRecord();

    const reading = LoopReading.cases.Count.make({
      count: 0,
      breakdown: [{ severity: "medium", count: 2 }],
      summary: null,
    });

    const exited = fold(running, [
      E.LoopChecked.make({
        ...base(running, 3),
        reading,
        met: true,
        after: TaskId.make("C1"),
        basis: { attempts: [], head: null },
        runId: null,
      }),
      E.LoopExited.make(base(running, 3)),
    ]);

    const loop = exited.constellation.loops?.[0];

    expect(loop?.status).toBe("exited");
    expect(loop?.rounds.find((r) => r.round === 3)?.met).toBe(true);
    expect(loopRow(rail(exited).rows).loop.state).toEqual({
      word: "done",
      tone: "accepted",
      detail: "in round 3",
    });
  });

  test("raising a capped Loop's cap runs it again, on the Task's definition too", () => {
    const capped = loopCappedRecord();

    const raised = fold(capped, [
      E.LoopHandedUp.make({ ...base(capped, 5), reason: "V21 keeps coming back" }),
      E.LoopCapRaised.make({ ...base(capped, 5), cap: 6, by: "user" }),
      E.LoopRoundStarted.make({ ...base(capped, 6) }),
    ]);

    const loop = raised.constellation.loops?.[0];

    expect(loop).toMatchObject({ status: "running", round: 6, cap: 6, handedUpAt: null });
    expect(raised.constellation.tasks.find((t) => t.id === "L1")?.loop?.cap).toBe(6);
  });

  test("a status is the one its event names: a raised cap alone leaves a capped Loop stopped", () => {
    const capped = loopCappedRecord();
    const raised = fold(capped, [E.LoopCapRaised.make({ ...base(capped, 5), cap: 6, by: "user" })]);

    expect(raised.constellation.loops?.[0]).toMatchObject({ status: "capped", cap: 6, round: 5 });
  });

  test("a tightened count is the Loop's and its Task's condition; the cap and status stay", () => {
    const capped = loopCappedRecord();

    const until = ExitCondition.cases.Count.make({
      of: CountSource.cases.OpenVulnerabilities.make({ severity: "medium" }),
      atMost: 0,
    });

    const cap = capped.constellation.loops?.[0]?.cap ?? 0;
    const next = fold(capped, [E.LoopTightened.make({ ...base(capped, 5), until, by: "lead" })]);

    expect(next.constellation.loops?.[0]).toMatchObject({ status: "capped", cap, until });
    expect(next.constellation.tasks.find((t) => t.id === "L1")?.loop).toEqual({ until, cap });
  });

  test("a plan that declares a Loop opens its Round 1", () => {
    const record = startedRecord(constellationOf({ tasks: [], attempts: [] }), 1);

    const declared = new Task(
      merged(task({ id: "L9", title: "Lint until clean" }), {
        loop: { until: ExitCondition.cases.Command.make({ command: "bun run lint" }), cap: 3 },
      })
    );

    const next = fold(record, [
      E.TaskDeclared.make({
        constellationId: record.constellation.id,
        revision: 2,
        task: declared,
      }),
    ]);

    expect(next.constellation.loops).toEqual([
      expect.objectContaining({ taskId: "L9", round: 1, cap: 3, status: "running" }),
    ]);
  });
});

describe("a Loop on the rail", () => {
  test("the current Round shows its own children, each in its state this Round", () => {
    const rows = rail(loopRunningRecord()).rows;

    // C1 was accepted in Round 2; in Round 3 it has not run yet.
    expect(states(children(rows))).toEqual({
      S1: "done",
      S2: "done",
      F6: "done",
      F7: "working",
      C1: "waiting",
    });
    expect(loopRow(rows).tally).toMatchObject({ done: 3, working: 1, waiting: 1 });
    // F7 is this Round's live Attempt: its row keeps what the worker is running.
    expect(
      children(rows).find((r) => r.task.id === "F7")?.projection.liveness?.current?.command
    ).toBe("bun test uploads");
  });

  test("its children lie side by side, and the return line runs from the last back to the first", () => {
    const { rows, wells } = rail(loopRunningRecord());
    const kids = children(rows);

    expect(new Set(kids.map((r) => r.tree.depth)).size).toBe(1);
    expect(kids.map((r) => wells.get(r.key)?.line)).toEqual([
      "start",
      "through",
      "through",
      "through",
      "end",
    ]);
    expect(wells.get("parent:L1")).toMatchObject({ top: true, bottom: false });
    expect(wells.get("task:C1")?.bottom).toBe(true);
    expect(wells.has("task:G1")).toBe(false);
  });

  test("an earlier Round shows that Round's fix Tasks and what its Attempts did", () => {
    const rows = rail(loopRunningRecord(), new Map([["L1", 1]])).rows;
    const { loop } = loopRow(rows);

    expect(states(children(rows))).toEqual({
      S1: "done",
      S2: "done",
      F1: "done",
      F2: "done",
      F3: "done",
      C1: "done",
    });
    expect(loop).toMatchObject({ shown: 1, earlier: true, notMet: true, actions: [] });
    expect(loop.note).toMatch(/^Round 1 · \d\d:\d\d to \d\d:\d\d · 6 attempts$/);
    expect(loop.aside).toBe("at the end of round 1");
    expect(loop.pips).toEqual(["shown", "run", "run", "left", "left"]);
  });

  test("a new Round reads its children as the Daemon projects them: one with no deps is ready", () => {
    const capped = loopCappedRecord();

    const next = fold(capped, [
      E.LoopCapRaised.make({ ...base(capped, 5), cap: 6, by: "user" }),
      E.LoopRoundStarted.make(base(capped, 6)),
    ]);

    expect(states(children(rail(next).rows))).toEqual({ S1: "ready", S2: "ready", C1: "ready" });
  });

  test("an earlier Round reaches Tasks nested under the Loop's children", () => {
    const record = nestedRecord();

    expect(states(taskRows(rail(record, undefined, ["P"]).rows))).toEqual({
      T: "working",
      F2: "working",
    });
    expect(states(taskRows(rail(record, new Map([["L1", 1]]), ["P"]).rows))).toEqual({
      T: "done",
    });
  });

  test("an ended Loop keeps its stepper, who ended it, and its earlier Rounds", () => {
    const running = loopRunningRecord();

    const ended = fold(running, [
      E.LoopEnded.make({ ...base(running, 3), by: "user", reason: null }),
    ]);

    const { loop } = loopRow(rail(ended).rows);

    expect(loop).toMatchObject({
      status: "ended",
      state: { word: "ended", tone: "faint", detail: "in round 3" },
      note: "Ended by you in round 3",
      actions: [],
    });
    expect(loopRow(rail(ended, new Map([["L1", 1]])).rows).loop).toMatchObject({
      shown: 1,
      earlier: true,
    });
  });

  test("a long Loop's stepper draws at most seven pips around the shown Round", () => {
    const loop = running50();

    expect(loopView(loop, undefined, [])).toMatchObject({
      pips: ["run", "run", "shown", "left", "left", "left", "left"],
      elided: { before: false, after: true },
    });
    expect(loopView(merged(loop, { round: 30 }), 25, [])).toMatchObject({
      pips: ["run", "run", "run", "shown", "run", "run", "run"],
      elided: { before: true, after: true },
    });
  });

  test("an exited long Loop names the Rounds it didn't need as a range", () => {
    const exited = loopExitedRecord().constellation.loops?.[0];

    if (exited === undefined) throw new Error("the fixture has a Loop");

    expect(loopView(merged(exited, { cap: 50 }), undefined, []).aside).toMatch(
      /^rounds 4 to 50 not needed · \d\d:\d\d$/
    );
  });

  test("stopped at its cap: neutral, waiting on the lead, with Raise cap and End loop", () => {
    const { loop, glyph } = loopRow(rail(loopCappedRecord()).rows);

    expect(glyph).toBe("blocked");
    expect(loop.state).toEqual({ word: "cap reached", tone: "neutral", detail: "" });
    expect(loop.note).toBe("Stopped after round 5 · waiting on the lead");
    expect(loop.actions).toEqual(["raise-cap", "end"]);
    expect(loop.notMet).toBe(true);
  });

  test("exited: the chip drops its 'until' and the Rounds left read as not needed", () => {
    const { loop } = loopRow(rail(loopExitedRecord()).rows);

    expect(loop.chip).toEqual({
      met: true,
      parts: [{ text: "no open vulnerability ≥ High" }],
    });
    expect(loop.pips).toEqual(["run", "run", "shown", "skipped", "skipped"]);
    expect(loop.aside).toMatch(/^rounds 4 and 5 not needed · \d\d:\d\d$/);
  });

  test("[ and ] step the Loop of the row they are on, and nothing outside a Loop", () => {
    const { rows, wells } = rail(loopRunningRecord());

    expect(railKey("[", rows, "task:F7", wells)).toEqual({ kind: "round", loop: "L1", by: -1 });
    expect(railKey("]", rows, "parent:L1", wells)).toEqual({ kind: "round", loop: "L1", by: 1 });
    expect(railKey("[", rows, "task:G1", wells)).toBeNull();
  });
});

describe("a Loop's reading", () => {
  test("a command reads its exit and summary against the Round before", () => {
    const reading = (count: number) =>
      LoopReading.cases.Command.make({
        command: "bun run lint",
        exitCode: 1,
        summary: `${count} errors`,
        count,
      });

    expect(readingView(reading(12), reading(31))).toEqual({
      kind: "text",
      text: "exit 1 · 12 errors · was 31",
      failed: false,
    });
  });

  test("a Vulnerability count reads as its open Severities, Critical first", () => {
    const reading = LoopReading.cases.Count.make({
      count: 1,
      breakdown: [
        { severity: "low", count: 1 },
        { severity: "medium", count: 0 },
        { severity: "critical", count: 1 },
      ],
      summary: null,
    });

    expect(readingView(reading)).toEqual({
      kind: "severity",
      badges: [
        { severity: "critical", count: 1 },
        { severity: "low", count: 1 },
      ],
    });
  });

  test("a count the Daemon couldn't take says why", () => {
    const reading = LoopReading.cases.Count.make({
      count: null,
      summary: "the Vulnerability store is unreadable",
    });

    expect(readingView(reading)).toEqual({
      kind: "text",
      text: "not counted · the Vulnerability store is unreadable",
      failed: false,
    });
  });

  test("the Lead's dismissals read by reason, and a total past the list counts the rest", () => {
    const entry = (id: string, reason: string, reopened: boolean) => ({
      id: VulnerabilityId.make(id),
      severity: "medium" as const,
      reason,
      note: "checked",
      reopened,
    });

    const reading = LoopReading.cases.Count.make({
      count: 0,
      leadDismissed: [entry("V-3", "false-positive", false), entry("V-4", "a-newer-reason", true)],
      leadDismissedTotal: 7,
      summary: null,
    });

    expect(leadDismissedOf(reading)).toEqual({
      entries: [
        { ...entry("V-3", "False positive", false) },
        { ...entry("V-4", "a-newer-reason", true) },
      ],
      more: 5,
      leftOut: { bySeverity: [], unknown: 5 },
    });
    expect(leadDismissedOf(LoopReading.cases.Count.make({ count: 0, summary: null }))).toBeNull();
  });

  test("a cut list says how many it left out at each Severity, and whose Lead dismissed one (ENG-1641)", () => {
    const entry = (id: string, severity: "high" | "medium") => ({
      id: VulnerabilityId.make(id),
      severity,
      reason: "mitigated",
      note: "checked",
      reopened: false,
    });

    const list = leadDismissedOf(
      LoopReading.cases.Count.make({
        count: 0,
        leadDismissed: [
          entry("V-3", "high"),
          { ...entry("V-4", "medium"), by: ConstellationId.make("c-other") },
        ],
        leadDismissedTotal: 9,
        leadDismissedBySeverity: [
          { severity: "high", count: 1 },
          { severity: "medium", count: 3 },
          { severity: "low", count: 4 },
        ],
        summary: null,
      })
    );

    expect(list?.more).toBe(7);
    expect(list?.leftOut).toEqual({
      bySeverity: [
        { severity: "medium", count: 2 },
        { severity: "low", count: 4 },
      ],
      unknown: 1,
    });
    expect(list?.entries.map((e) => e.by)).toEqual([undefined, "c-other"]);
  });
});
