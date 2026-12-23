import { describe, expect, test } from "bun:test";
import { TaskId } from "@polaris/protocol";
import { constellationOf, worker } from "../../constellation/preview/graph.ts";
import { merged, startedRecord } from "../../constellation/model/fold.ts";
import { fixtureRecord, fixtureSessions, LOOP_TASK } from "./fixture.ts";
import {
  EMPTY_LEAD_SUMMARY,
  groupsOverflowLine,
  IN_PLAY_WORD,
  inPlayOverflowLine,
  leadSummary,
  loopLine,
  NO_SESSIONS,
  rankedGroups,
} from "./index.ts";
import { countedTasks, railOf } from "./rail.ts";

describe("the Lead summary on 120 Tasks", () => {
  test.each([
    {
      name: "with the Host's sessions",
      sessions: fixtureSessions(),
      shown: ["D1 needs you", "C1 needs you", "C2 needs you", "C3 in review"],
      rest: "+ 3 in review · 2 blocked · 23 working",
    },
    {
      name: "without them, D1's approval unseen",
      sessions: NO_SESSIONS,
      shown: ["C1 needs you", "C2 needs you", "C3 in review", "C4 in review"],
      rest: "+ 2 in review · 2 blocked · 24 working",
    },
  ])(
    "IN PLAY shows four, needs you first, and folds the rest ($name)",
    ({ sessions, shown, rest }) => {
      const summary = leadSummary(fixtureRecord(), sessions);

      expect(summary.inPlay.map((t) => `${t.taskId} ${IN_PLAY_WORD[t.state]}`)).toEqual([...shown]);
      expect(inPlayOverflowLine(summary.inPlayOverflow)).toBe(rest);
    }
  );

  test("GROUPS shows the three that need attention most and folds the rest", () => {
    const summary = leadSummary(fixtureRecord(), fixtureSessions());

    expect(summary.groups.map((g) => g.name)).toEqual([
      "C · Tool surface",
      "D · Daemon transport",
      "E · Desktop tab",
    ]);
    expect(groupsOverflowLine(summary.groupsOverflow)).toBe("+ 6 groups, 2 done");
  });

  test("a Loop is one line with its Round and the highest open Severity", () => {
    const record = fixtureRecord();
    const rows = countedTasks(railOf(record, NO_SESSIONS));
    const line = rankedGroups(record.constellation, rows).find((l) => l.id === LOOP_TASK);

    expect(
      line?.kind === "loop" ? [loopLine(line), line.openSeverity, line.openCount] : null
    ).toEqual(["↻ Security sweep round 2 of 3", "high", 1]);
    expect(
      rankedGroups(record.constellation, rows).some((l) => l.name === "S · Security sweep")
    ).toBe(false);
  });

  test("progress counts every Task and the pending question is the user's oldest", () => {
    const record = fixtureRecord();
    const [asked] = record.constellation.openQuestions ?? [];

    if (asked === undefined) throw new Error("No open question in the fixture");

    const later = merged(asked, {
      question: merged(asked.question, { id: "q-later", text: "Keep the old tokens?" }),
      askedAt: new Date().toISOString(),
    });

    const twoAsked = {
      ...record,
      constellation: merged(record.constellation, { openQuestions: [later, asked] }),
    };

    const summary = leadSummary(twoAsked, fixtureSessions());

    expect([summary.progress.accepted, summary.progress.total, summary.progress.needsYou]).toEqual([
      53, 116, 3,
    ]);
    expect(summary.pendingQuestion).toEqual({
      taskId: TaskId.make("C1"),
      sessionId: worker("C1"),
      text: "Revoke on archive or on Attempt end?",
    });
  });

  test("a Constellation with no Tasks yet has the empty summary", () => {
    const empty = startedRecord(
      constellationOf({ tasks: [], attempts: [], pendingNotifications: [] }),
      1
    );

    expect(leadSummary(empty)).toEqual(EMPTY_LEAD_SUMMARY);
  });
});
