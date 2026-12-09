import { describe, expect, test } from "bun:test";
import { TaskId } from "@polaris/protocol";
import {
  fixtureLoop,
  fixtureRecord,
  inRound,
  LOOP_GROUP,
  LOOP_TASK,
  loopOwner,
  loopTask,
} from "./fixture.ts";
import { groupsOverflowLine, leadSummary, NO_SESSIONS, rankedGroups } from "./index.ts";
import { countedTasks, railOf } from "./rail.ts";

/** Round 2 finished: every Task the Loop counts in it is accepted. */
const roundDone = ["X4", "X5", "R1"].map((id) => inRound(id, "accepted", 2));

const handed = { handedUpAt: new Date().toISOString(), handedUpReason: "Cap reached" };

describe("a Loop in the Lead preview ranks and counts by its own state", () => {
  test.each([
    {
      name: "capped and handed up to you",
      loop: { status: "capped" as const, ...handed },
      shown: ["C · Tool surface", "Security sweep", "D · Daemon transport"],
      rest: "+ 6 groups, 2 done",
    },
    {
      name: "its check not run, handed up to you",
      loop: { status: "unchecked" as const, ...handed },
      shown: ["C · Tool surface", "Security sweep", "D · Daemon transport"],
      rest: "+ 6 groups, 2 done",
    },
    {
      name: "capped, with the Lead",
      loop: { status: "capped" as const },
      shown: ["C · Tool surface", "D · Daemon transport", "Security sweep"],
      rest: "+ 6 groups, 2 done",
    },
    {
      name: "running, its Round awaiting the exit check",
      loop: { status: "running" as const },
      shown: ["C · Tool surface", "D · Daemon transport", "E · Desktop tab"],
      rest: "+ 6 groups, 2 done",
    },
  ])("$name: never folded as done", ({ loop, shown, rest }) => {
    const record = fixtureRecord({ attempts: roundDone, loops: [fixtureLoop(loop)] });
    const summary = leadSummary(record, NO_SESSIONS);

    expect(summary.groups.map((g) => g.name)).toEqual([...shown]);
    expect(groupsOverflowLine(summary.groupsOverflow)).toBe(rest);
  });

  test("a finished Round that is still running ranks above finished groups", () => {
    const record = fixtureRecord({
      attempts: roundDone,
      loops: [fixtureLoop({ status: "running" })],
    });

    const names = rankedGroups(record.constellation, countedTasks(railOf(record, NO_SESSIONS))).map(
      (l) => l.name
    );

    expect(names.indexOf("Security sweep")).toBeLessThan(names.indexOf("A · Events and store"));
  });

  test("a Loop with no Tasks yet, or none in its Round, is still a Loop line", () => {
    const record = fixtureRecord({
      tasks: [
        loopOwner({ id: "L2", title: "Lint sweep", group: "T · Lint" }),
        loopOwner({ id: "L3", title: "Docs sweep", group: "U · Docs" }),
        loopTask({ id: "Y1", title: "Fix Y1", group: "U · Docs", parent: "L3", round: 1 }),
      ],
      loops: [
        fixtureLoop({}),
        fixtureLoop({ taskId: TaskId.make("L2"), round: 1, rounds: [] }),
        fixtureLoop({ taskId: TaskId.make("L3"), round: 2 }),
      ],
    });

    const lines = rankedGroups(record.constellation, countedTasks(railOf(record, NO_SESSIONS)));

    expect(
      lines.flatMap((l) => (l.kind === "loop" ? [`${l.id} ${l.round}`] : [])).toSorted()
    ).toEqual([`${LOOP_TASK} 2`, "L2 1", "L3 2"]);
    expect(lines.some((l) => l.kind === "group" && [LOOP_GROUP, "T · Lint"].includes(l.name))).toBe(
      false
    );
  });
});
