import { afterEach, expect, test } from "bun:test";
import { TurnItem } from "@polaris/protocol";
import { Effect } from "effect";
import { events as eventsFor } from "./testing/events.ts";
import { FAKE_SESSION_ID, ofTag, stopFakes, turnInput, withSession } from "./testing/FakeServer.ts";

afterEach(stopFakes);

const ev = eventsFor(FAKE_SESSION_ID);

/** A `todowrite` input as OpenCode 2.x's tool takes it; `done` items completed, the next in progress. */
const todos = (done: number) => ({
  todos: [
    ...["Read the docs", "Write the fix", "Run the tests"].map((content, n) => ({
      content,
      status: n < done ? "completed" : n === done ? "in_progress" : "pending",
    })),
    { content: "Add a database table", status: "cancelled" },
  ],
});

const status = (n: number, done: number): "completed" | "in-progress" | "pending" => {
  if (n < done) return "completed";

  return n === done ? "in-progress" : "pending";
};

/** A plan's id and steps; the item clock's times are not what these tests are about. */
const plan = (key: string, done: number) => ({
  id: `plan:${key}`,
  steps: ["Read the docs", "Write the fix", "Run the tests"].map((text, n) => ({
    text,
    status: status(n, done),
    detail: null,
  })),
});

const planOf = (item: TurnItem) =>
  TurnItem.guards.Plan(item) ? { id: item.id, steps: item.steps } : item;

const writeTodos = (sessionEvents: typeof ev, id: string, done: number) => [
  ...sessionEvents.toolCalled(id, "todowrite", todos(done)),
  sessionEvents.toolSuccess(id, "updated"),
];

test("todowrite is the Turn's to-do list, completed with its last state, and no tool row", async () => {
  const { events } = await withSession(({ session, emit, waitFor }) =>
    Effect.gen(function* () {
      yield* session.sendTurn(turnInput("turn-1", "go"));
      emit(ev.started(), ...writeTodos(ev, "call_1", 0), ...writeTodos(ev, "call_2", 2));
      emit(ev.succeeded());
      yield* waitFor("TurnEnded");
    })
  );

  const updated = ofTag(events, "ItemUpdated").map((e) => e.item);
  const completed = ofTag(events, "ItemCompleted").map((e) => e.item);

  expect([...updated, ...completed].filter(TurnItem.guards.ToolCall)).toEqual([]);
  expect(updated.map(planOf)).toEqual([plan("turn-1", 0), plan("turn-1", 2)]);
  expect(completed.map(planOf)).toEqual([plan("turn-1", 2)]);
});

test("a rejected todowrite does not replace the last successful list", async () => {
  const { events } = await withSession(({ session, emit, waitFor }) =>
    Effect.gen(function* () {
      yield* session.sendTurn(turnInput("turn-1", "go"));
      emit(
        ev.started(),
        ...ev.toolCalled("c1", "todowrite", {
          todos: [{ content: "Accepted task", status: "in_progress" }],
        }),
        ev.toolSuccess("c1", "updated"),
        ...ev.toolCalled("c2", "todowrite", {
          todos: [{ content: "Rejected task", status: "pending" }],
        }),
        ev.toolFailed("c2", "permission.rejected", "Denied"),
        ev.succeeded()
      );
      yield* waitFor("TurnEnded");
    })
  );

  const accepted: Pick<Extract<TurnItem, { _tag: "Plan" }>, "id" | "steps"> = {
    id: "plan:turn-1",
    steps: [{ text: "Accepted task", status: "in-progress", detail: null }],
  };

  expect(ofTag(events, "ItemUpdated").map((e) => planOf(e.item))).toEqual([accepted]);
  expect(ofTag(events, "ItemCompleted").map((e) => planOf(e.item))).toEqual([accepted]);
});

test("a Subagent's todowrite is its own list, completed when it ends", async () => {
  const child = eventsFor("ses_child");

  const { events } = await withSession(({ session, emit, waitFor }) =>
    Effect.gen(function* () {
      yield* session.sendTurn(turnInput("turn-1", "delegate"));
      emit(
        ev.started(),
        ...ev.toolCalled("call_s", "subagent", { agent: "explore", description: "Look around" }),
        ev.created("ses_child"),
        child.started(),
        ...writeTodos(child, "call_c", 1),
        child.succeeded()
      );
      yield* waitFor("SubagentEnded");
    })
  );

  const plans = ofTag(events, "ItemCompleted").filter((e) => TurnItem.guards.Plan(e.item));

  expect(
    plans.map((e) => ({ turnId: String(e.turnId), subagentId: String(e.subagentId) }))
  ).toEqual([{ turnId: "turn-1", subagentId: "ses_child" }]);
  expect(plans.map((e) => planOf(e.item))).toEqual([plan("ses_child", 1)]);
});
