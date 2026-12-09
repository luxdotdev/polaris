import { describe, expect, test } from "bun:test";
import { TaskId } from "@polaris/protocol";
import {
  APPROVING,
  ASKING,
  fixtureRecord,
  fixtureSessions,
  HANDED,
} from "../../constellation/fixture.ts";
import { NO_SESSIONS } from "../../constellation/rail.ts";
import { groupView, leadPreview, taskPreview } from "./model.ts";

const texts = (counts: ReadonlyArray<{ readonly text: string }>) => counts.map((c) => c.text);

describe("the Lead preview of a 120-Task Constellation", () => {
  const preview = leadPreview(fixtureRecord(), fixtureSessions());

  test("never draws the whole tree: four IN PLAY lines, three GROUPS lines, the rest folded", () => {
    expect(preview.total).toBe(116);
    expect(preview.inPlay.map((l) => l.taskId)).toEqual(["D1", "C1", "C2", "C3"]);
    expect(preview.inPlayRest).toBe("+ 3 in review · 2 blocked · 23 working");
    expect(preview.groups).toHaveLength(3);
    expect(preview.groupsRest).toBe("+ 6 groups, 2 done");
  });

  test("the strip is one proportional bar with the counts beside it", () => {
    expect(preview.strip.reduce((sum, p) => sum + p.share, 0)).toBeCloseTo(1);
    expect(texts(preview.counts)).toEqual([
      "3 need you",
      "4 in review",
      "23 working",
      "2 blocked",
      "53 done",
    ]);
  });

  test("an approval, a question and a handed-up Claim each say which they are", () => {
    expect(preview.inPlay.slice(0, 3).map((l) => [l.taskId, l.word])).toEqual([
      [APPROVING, "approval"],
      [ASKING, "asks you"],
      [HANDED, "handed to you"],
    ]);
  });

  test("a group's bar starts with what needs you and its tally names it", () => {
    const top = preview.groups[0];

    expect(top?.kind).toBe("group");

    if (top?.kind !== "group") return;
    expect(top.bar[0]).toEqual({ tone: "needs-you", share: 2 / 16 });
    expect(texts(top.tally)).toEqual(["2 need you", "2 in review", "6 working"]);
  });

  test("the pending question is the asking worker's", () => {
    expect(preview.question?.taskId).toBe(TaskId.make(ASKING));
  });
});

test("the strip's counts agree with IN PLAY and its overflow line", () => {
  const preview = leadPreview(fixtureRecord(), fixtureSessions());
  const counted = preview.counts.filter((c) => c.tone !== "accepted");
  const inCounts = counted.reduce((sum, c) => sum + Number.parseInt(c.text, 10), 0);
  const rest = Object.values(preview.summary.inPlayOverflow).reduce((a, b) => a + b, 0);

  expect(inCounts).toBe(preview.inPlay.length + rest);
});

describe("a group line", () => {
  test("with nothing left to do reads as done", () => {
    const view = groupView({
      kind: "group",
      id: TaskId.make("A1"),
      name: "A · Events and store",
      segments: { done: 20 },
      done: 20,
      total: 20,
    });

    expect(view.kind === "group" ? texts(view.tally) : null).toEqual(["20/20 done"]);
  });
});

describe("a Task in the drill-in preview", () => {
  const record = fixtureRecord();

  test("a handed-up Claim can be reviewed here, with the Lead's reason and what's not done", () => {
    const task = taskPreview(record, NO_SESSIONS, HANDED);

    expect(task?.kicker).toBe("claim · handed to you");
    expect(task?.actions).toBe("review");
    expect(task?.reason).toBe("Touches the wire format");
    expect(task?.notDone).toEqual(["Trace for handover (needs B5)"]);
    expect(task?.checks.map((c) => c.label)).toEqual(["spec", "tests", "trace"]);
  });

  test("an accepted Task is only read", () => {
    expect(taskPreview(record, NO_SESSIONS, "A1")?.actions).toBe("read");
  });

  test("a worker waiting on an approval says approval", () => {
    expect(taskPreview(record, fixtureSessions(), APPROVING)?.kicker).toBe("approval");
  });

  test("a Task the graph doesn't hold has no preview", () => {
    expect(taskPreview(record, NO_SESSIONS, "Z9")).toBeNull();
  });
});
