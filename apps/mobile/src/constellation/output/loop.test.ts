import { expect, test } from "bun:test";
import {
  CountSource,
  ExitCondition,
  Loop,
  type LoopStatus,
  LoopReading,
  LoopRound,
  type Severity,
  TaskId,
} from "@polaris/protocol";
import { loopChip } from "./loop.ts";

const lint = ExitCondition.cases.Command.make({ command: "bun run lint" });

const open = (severity: Severity, atMost: number) =>
  ExitCondition.cases.Count.make({
    of: CountSource.cases.OpenVulnerabilities.make({ severity }),
    atMost,
  });

/** A Loop in round 2 whose first round's check read `met`. */
const loop = (until: ExitCondition, status: LoopStatus, met = false) =>
  new Loop({
    taskId: TaskId.make("S1"),
    until,
    cap: 3,
    round: 2,
    status,
    rounds: [
      new LoopRound({
        round: 1,
        startedAt: "2026-12-15T13:00:00Z",
        reading: LoopReading.cases.Checks.make({ checks: 4, claims: 2, failed: ["lint"] }),
        met,
        checkedAt: "2026-12-15T13:30:00Z",
        after: null,
      }),
    ],
    endedBy: null,
    endedReason: null,
    handedUpAt: null,
    handedUpReason: null,
  });

const words = (until: ExitCondition, status: LoopStatus) =>
  loopChip(loop(until, status))
    .parts.map((p) => p.text)
    .join(" ");

test.each([
  [lint, "until bun run lint passes", "bun run lint passes"],
  [open("high", 0), "until no open vulnerability ≥ High", "no open vulnerability ≥ High"],
  [
    open("critical", 1),
    "until at most 1 open vulnerability ≥ Critical",
    "at most 1 open vulnerability ≥ Critical",
  ],
  [
    open("medium", 3),
    "until at most 3 open vulnerabilities ≥ Medium",
    "at most 3 open vulnerabilities ≥ Medium",
  ],
  [
    ExitCondition.cases.Checks.make({}),
    "until every check on the round's claims passes",
    "every check on the round's claims passes",
  ],
])(
  "a loop's exit condition reads as on the desktop, without until once met",
  (until, runs, met) => {
    expect(words(until, "running")).toBe(runs);
    expect(words(until, "exited")).toBe(met);
  }
);

test("only the command is code", () => {
  const code = loopChip(loop(lint, "running")).parts.filter((p) => p.code);

  expect(code.map((p) => p.text)).toEqual(["bun run lint"]);
});

test.each([
  ["running", false, { met: false, notMet: false }],
  ["exited", true, { met: true, notMet: false }],
  ["capped", false, { met: false, notMet: true }],
  ["unchecked", false, { met: false, notMet: true }],
  ["ended", false, { met: false, notMet: false }],
] as const)("a %s loop's chip says whether its condition held", (status, met, says) => {
  expect(loopChip(loop(lint, status, met))).toMatchObject(says);
});
