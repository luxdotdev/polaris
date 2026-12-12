import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { EventFromLogic } from "xstate";
import { commitMachine, commitStateOf } from "./commitFlow.ts";

type CommitEvent = EventFromLogic<typeof commitMachine>;

const ERROR = { code: "E-DATA-SQL", message: "duplicate key", fix: "Choose another value." };

const COUNT = { changes: 1, rows: 1 };

const EVENTS = [1, 2].flatMap((attempt): CommitEvent[] => [
  { type: "request", attempt, confirm: false },
  { type: "request", attempt, confirm: true },
  { type: "confirm", attempt },
  { type: "landed", attempt, count: COUNT },
  { type: "failed", attempt, error: ERROR },
  { type: "conflicted", attempt },
]);

const walk = walkMachine(commitMachine, {
  events: [...EVENTS, { type: "cancel" }, { type: "edited" }],
});

test("every phase of a commit is reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(
    new Set(["idle", "confirming", "committing", "failed", "committed"])
  );
});

test("a commit starts only from a request with none due, or the confirm; never while one is on its way", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (nextState.value !== "committing" || state.value === "committing") continue;

    expect(
      (event.type === "request" && !event.confirm && state.value !== "confirming") ||
        (event.type === "confirm" && state.value === "confirming")
    ).toBe(true);
  }

  for (const { state, event, nextState } of walk.edges)
    if (state.value === "committing" && (event.type === "request" || event.type === "confirm"))
      expect(nextState).toBe(state);
});

test("only the answer to the commit on its way moves it", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (state.value !== "committing" || nextState === state) continue;

    expect("attempt" in event && event.attempt).toBe(state.context.attempt);
  }

  for (const { state, event, nextState } of walk.edges)
    if (state.value !== "committing" && ["landed", "failed", "conflicted"].includes(event.type))
      expect(nextState).toBe(state);
});

test("a new edit clears the last commit's word, and never a commit on its way or a confirm", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "edited") continue;

    if (state.value === "failed" || state.value === "committed")
      expect(nextState.value).toBe("idle");
    else expect(nextState).toBe(state);
  }
});

test("cancel takes a confirm back to idle, and moves nothing else", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "cancel") continue;

    if (state.value === "confirming") expect(nextState.value).toBe("idle");
    else expect(nextState).toBe(state);
  }
});

test("the views read the error and the count exactly when the commit failed or landed", () => {
  const landed = new Set<unknown>();

  for (const state of walk.states) {
    const shown = commitStateOf(state);

    expect(shown.status).toBe(state.value);

    if (shown.status === "failed") expect(shown.error).toBe(ERROR);

    if (shown.status === "committed") landed.add(shown.count);
  }

  expect([...landed]).toEqual([COUNT]);
});
