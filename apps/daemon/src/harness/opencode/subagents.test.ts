import { afterEach, expect, test } from "bun:test";
import { ApprovalDecision, TurnTrigger } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { events as eventsFor, readFixture } from "./testing/events.ts";
import { FAKE_SESSION_ID } from "./testing/FakeServer.ts";
import { ofTag, stopFakes, turnInput, withSession } from "./testing/FakeServer.ts";

afterEach(stopFakes);

const PARENT = "ses_dcc84bec7ffeZsJAvz6LPoq5IN";

const CHILD = "ses_dcc84b8c2ffe5w0B2WmWHxQ3ky";

test("a background Subagent, replayed from a real trace: its work is its own, and its report starts a Turn", async () => {
  const { events } = await withSession(
    ({ session, emit, waitFor }) =>
      Effect.gen(function* () {
        yield* session.sendTurn(turnInput("turn-1", "Use a subagent to run `echo from-child`."));
        emit(...readFixture("subagent.jsonl"));
        yield* waitFor("TurnStarted");
        yield* waitFor("TurnEnded", (e) => e.turnId !== "turn-1");
      }),
    { sessionId: PARENT }
  );

  expect(ofTag(events, "SubagentStarted")).toMatchObject([
    {
      turnId: "turn-1",
      subagentId: CHILD,
      parentItemId: "call_c49dacd5c5b14c03b82467c8",
      title: "Run echo command",
      agent: "general",
      model: "opencode/big-pickle",
      background: true,
    },
  ]);

  // The child's command and reply belong to the Subagent, not to the parent's transcript.
  const childItems = ofTag(events, "ItemCompleted").filter((e) => e.subagentId === CHILD);
  expect(childItems.map((e): ReadonlyArray<string> => [e.turnId, e.item._tag])).toEqual([
    ["turn-1", "CommandExecution"],
    ["turn-1", "AssistantMessage"],
  ]);
  expect(childItems[0]?.item).toMatchObject({ command: "echo from-child", output: "from-child\n" });

  expect(ofTag(events, "SubagentEnded")).toMatchObject([
    {
      subagentId: CHILD,
      status: "completed",
      report: "Ran `echo from-child`. Exact stdout:\n\n```\nfrom-child\n```",
    },
  ]);

  // The parent's first Turn ended before the child did; the report began a Turn of its own.
  const [first, second] = ofTag(events, "TurnEnded");
  const [reported] = ofTag(events, "TurnStarted");
  expect(first).toMatchObject({ turnId: "turn-1", status: "completed" });
  expect(reported).toMatchObject({
    prompt: null,
    trigger: TurnTrigger.cases.BackgroundTasksReported.make({
      tasks: [{ id: CHILD, kind: "subagent" }],
    }),
  });
  expect(second).toMatchObject({ turnId: reported?.turnId, status: "completed" });
  expect(events.indexOf(ofTag(events, "SubagentEnded")[0]!)).toBeLessThan(
    events.indexOf(reported!)
  );

  const parentReplies = ofTag(events, "ItemCompleted")
    .filter((e) => e.subagentId === undefined && Predicate.isTagged(e.item, "AssistantMessage"))
    .map((e): string => e.turnId);

  expect(parentReplies).toEqual(["turn-1", "turn-1", String(reported?.turnId)]);

  // While the child ran it was a background task; once reported, none is left.
  const tasks = ofTag(events, "BackgroundTasksChanged").map((e) => e.tasks.map((t) => t.id));
  expect(tasks[0]).toEqual([CHILD]);
  expect(tasks.at(-1)).toEqual([]);
});

test("a Subagent's approval names it, is answered on its session, and is withdrawn when it stops", async () => {
  const ev = eventsFor(FAKE_SESSION_ID);
  const child = eventsFor("ses_child");

  const { events, fake } = await withSession(({ session, emit, waitFor }) =>
    Effect.gen(function* () {
      yield* session.sendTurn(turnInput("turn-1", "delegate"));
      emit(
        ev.started(),
        ...ev.toolCalled("call_s", "subagent", { agent: "explore", description: "Look around" }),
        ev.created("ses_child"),
        child.started(),
        child.permission("per_c1", "shell", ["ls"]),
        child.permission("per_c2", "shell", ["pwd"])
      );
      const asked = yield* waitFor("ApprovalRequested");
      yield* session.respond(
        asked.requestId,
        ApprovalDecision.cases.Allow.make({ remember: true })
      );
      emit(child.interrupted());
      yield* waitFor("SubagentEnded");
    })
  );

  expect(ofTag(events, "SubagentStarted")[0]).toMatchObject({
    title: "Look around",
    agent: "explore",
    parentItemId: "call_s",
  });

  const [first, second] = ofTag(events, "ApprovalRequested");
  expect(first).toMatchObject({ subagentId: "ses_child", turnId: "turn-1", title: "ls" });
  expect(fake.sent("POST /api/session/ses_child/permission/per_c1/reply")[0]?.body).toEqual({
    decision: "always",
  });
  expect(ofTag(events, "ApprovalWithdrawn").map((e) => e.requestId)).toEqual([second!.requestId]);
  expect(ofTag(events, "SubagentEnded")[0]).toMatchObject({ status: "interrupted" });
});
