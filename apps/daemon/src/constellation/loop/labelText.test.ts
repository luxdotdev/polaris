/** A Loop's status and reports say why a pre-existing record counts or doesn't (ENG-1806). */
import { expect, test } from "bun:test";
import {
  Constellation,
  CountSource,
  ExitCondition,
  Loop,
  LoopReading,
  LoopRound,
  type LoopStatus,
  NotificationItem,
  type Severity,
  TaskId,
} from "@polaris/protocol";
import { planned } from "../../engine/constellation.testing.ts";
import { v } from "../../vulnerabilities/decider.testing.ts";
import { graphData } from "../data.ts";
import { countOpen } from "./check.ts";
import { loopNotificationLine, loopStatusLines } from "./format.ts";

const L = TaskId.make("L");

const of = CountSource.cases.OpenVulnerabilities.make({ severity: "high" });

const row = (
  id: number,
  severity: Severity,
  agreedBy?: "session" | "lead" | null,
  preExisting = agreedBy !== undefined
) => ({ id: v(id), severity, status: "open", preExisting, agreedBy });

/** The Loop after Round 1 took `reading`. */
const loopRead = (reading: LoopReading, status: LoopStatus) => {
  const base = graphData(planned().graph);

  const loop = new Loop({
    taskId: L,
    until: ExitCondition.cases.Count.make({ of, atMost: 0 }),
    cap: 1,
    round: 1,
    status,
    rounds: [
      new LoopRound({
        round: 1,
        startedAt: base.createdAt,
        reading,
        met: status === "exited",
        checkedAt: base.createdAt,
        after: null,
      }),
    ],
    endedBy: null,
    endedReason: null,
    handedUpAt: null,
    handedUpReason: null,
  });

  return { loop, record: { ...planned(), graph: new Constellation({ ...base, loops: [loop] }) } };
};

/** The Loop after Round 1 read `rows`. */
const loopOf = (rows: ReadonlyArray<ReturnType<typeof row>>, status: LoopStatus = "capped") => {
  const { head: _head, acceptedChanges: _changes, ...read } = countOpen(rows, of);

  return loopRead(LoopReading.cases.Count.make(read), status);
};

test("status says who agreed, what still counts, and how it leaves the count", () => {
  const { loop } = loopOf([
    row(1, "high", "session"),
    row(2, "critical", "lead"),
    row(3, "high", null),
    row(4, "medium", null),
    row(5, "low"),
  ]);

  const status = loopStatusLines(loop).join("\n");

  expect(status).toContain("1 open (1 high)");
  expect(status).toContain("V-1 (High, pre-existing, another session agreed: not counted)");
  expect(status).toContain("V-2 (Critical, pre-existing, the Lead agreed: not counted)");
  expect(status).toContain("V-3 (High, pre-existing, nobody agreed: counted)");
  // Below the Loop's Severity it never counted, agreed or not.
  expect(status).toContain("V-4 (Medium, pre-existing, nobody agreed)");
  expect(status).toContain("V-5 (Low)");
  expect(status).toContain("1 counted record is labelled pre-existing");
  expect(status).toContain("(V-3): each leaves the count once another session finds it");
  expect(status).toContain("vulnerability_dismiss { id, agreePreExisting: true, note }");
});

test("a Loop at its cap tells the Lead which records wait on an agreement; one with none doesn't", () => {
  const line = (rows: ReadonlyArray<ReturnType<typeof row>>) =>
    loopNotificationLine(
      loopOf(rows).record,
      NotificationItem.cases.Loop.make({ taskId: L, round: 1, outcome: "capped" })
    );

  expect(line([row(3, "high", null)])).toContain("(V-3): each leaves the count once");
  expect(line([row(1, "high", "lead"), row(6, "high")])).not.toContain("leaves the count");
});

test("the exit report says why each pre-existing record was left out", () => {
  const { record } = loopOf([row(1, "high", "session"), row(2, "critical", "lead")], "exited");

  const line = loopNotificationLine(
    record,
    NotificationItem.cases.Loop.make({ taskId: L, round: 1, outcome: "exited" })
  );

  expect(line).toContain("0 open");
  expect(line).toContain(
    "Still open: V-1 (High, pre-existing, another session agreed: not counted), V-2 (Critical, pre-existing, the Lead agreed: not counted)."
  );
});

test("a reading from before agreements says only that a record is pre-existing", () => {
  const older = loopRead(
    LoopReading.cases.Count.make({
      count: 0,
      breakdown: [{ severity: "high", count: 0 }],
      remaining: [{ id: v(1), severity: "high", preExisting: true }],
      summary: null,
    }),
    "exited"
  );

  expect(loopStatusLines(older.loop).join("\n")).toContain("Still open: V-1 (High, pre-existing).");
});

test("a list past its cap keeps the records that count", () => {
  const agreed = Array.from({ length: 60 }, (_, i) => row(i + 1, "high", "session"));
  const { remaining, count } = countOpen([...agreed, row(99, "high", null)], of);

  expect(count).toBe(1);
  expect(remaining[0]).toMatchObject({ id: v(99), agreedBy: null });
});
