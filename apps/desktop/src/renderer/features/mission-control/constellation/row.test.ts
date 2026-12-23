import { describe, expect, test } from "bun:test";
import { merged } from "../../constellation/model/fold.ts";
import { approvalIn, APPROVING, FIXTURE_HOST, fixtureRecord, fixtureSessions } from "./fixture.ts";
import { acceptedLine, ASK_WORD, leadItem, leadLine, workerSessionIds } from "./index.ts";
import { attempt, LEAD, worker } from "../../constellation/preview/graph.ts";

const nested = (item: ReturnType<typeof leadItem>) =>
  item?.needsYou.map((w) => [w.taskId, ASK_WORD[w.ask]]);

describe("the Lead row", () => {
  test("one row for 120 Tasks: live workers and accepted Tasks, in the row's words", () => {
    const item = leadItem(FIXTURE_HOST, fixtureRecord(), fixtureSessions());

    expect(item === null ? null : leadLine(item.workers)).toBe("lead · 32 workers");
    expect(item === null ? null : acceptedLine(item.accepted, item.total)).toBe("53/116 accepted");
  });

  test("only workers that need the user nest: an approval, a question, a handed-up Claim", () => {
    expect(nested(leadItem(FIXTURE_HOST, fixtureRecord(), fixtureSessions()))).toEqual([
      ["D1", "asks you"],
      ["C1", "asks you"],
      ["C2", "handed to you"],
    ]);
  });

  test("a worker leaves the Lead's row once its question is answered and its approval resolved", () => {
    const record = fixtureRecord();

    const answered = {
      ...record,
      constellation: merged(record.constellation, { openQuestions: [] }),
    };

    const sessions = new Map(fixtureSessions());
    const entry = sessions.get(worker(APPROVING));

    if (entry !== undefined) sessions.set(worker(APPROVING), { ...entry, pendingApprovals: [] });

    expect(nested(leadItem(FIXTURE_HOST, answered, sessions))).toEqual([["C2", "handed to you"]]);
  });

  test("a Gate the Lead runs while its own approval waits never nests the Lead under itself", () => {
    const gate = attempt({ taskId: "G1", state: "working", minutes: 5, session: LEAD });
    const sessions = new Map(fixtureSessions());
    const lead = sessions.get(LEAD);

    if (lead !== undefined) sessions.set(LEAD, { ...lead, pendingApprovals: [approvalIn(LEAD)] });

    const item = leadItem(FIXTURE_HOST, fixtureRecord({ attempts: [gate] }), sessions);

    expect(nested(item)).toEqual([
      ["D1", "asks you"],
      ["C1", "asks you"],
      ["C2", "handed to you"],
    ]);
  });

  test("an archived Constellation has no row", () => {
    const record = fixtureRecord();

    const archived = {
      ...record,
      constellation: merged(record.constellation, { state: "archived" }),
    };

    expect(leadItem(FIXTURE_HOST, archived, fixtureSessions())).toBeNull();
  });

  test("every worker's session is left to its Lead, the Lead's own never", () => {
    // The Lead runs a Gate itself, so its own session is among the Attempts'.
    const gate = attempt({ taskId: "G1", state: "working", minutes: 5, session: LEAD });
    const record = fixtureRecord({ attempts: [gate] });
    const { attempts, leadSessionId } = record.constellation;
    const workers = workerSessionIds([record]);
    const others = attempts.filter((a) => a.sessionId !== leadSessionId);

    expect(others).toHaveLength(attempts.length - 1);
    expect(workers).toEqual(new Set(others.map((a) => a.sessionId)));
  });
});
