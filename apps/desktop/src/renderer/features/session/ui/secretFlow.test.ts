import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { secretCardMachine } from "./secretFlow.ts";

const EVENTS = [
  { type: "save", attempt: 1 },
  { type: "save", attempt: 2 },
  { type: "reply", attempt: 1, failure: null },
  { type: "reply", attempt: 1, failure: "No" },
  { type: "reply", attempt: 2, failure: null },
  { type: "reply", attempt: 2, failure: "No" },
  { type: "edit" },
  { type: "decline" },
] as const;

const walk = walkMachine(secretCardMachine, { events: [...EVENTS] });

test("every phase of the card is reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(
    new Set(["editing", "saving", "failed", "saved", "declined"])
  );
});

test("a request is declined only while nothing is being saved, and never after a save landed", () => {
  for (const { state, nextState } of walk.edges)
    if (nextState.value === "declined" && state.value !== "declined")
      expect(["editing", "failed"]).toContain(state.value);
});

test("a save leaves saving only by the reply to that save", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (state.value !== "saving" || nextState === state) continue;

    expect(event.type).toBe("reply");
    expect(event.type === "reply" && event.attempt).toBe(state.context.attempt);
  }
});

test("the card shows a failure exactly when the last save's reply was one", () => {
  for (const state of walk.states)
    expect(state.context.failure !== null).toBe(state.value === "failed");
});

test("a saved or declined card takes nothing more until the Host settles it", () => {
  for (const { state, nextState } of walk.edges)
    if (state.status === "done") expect(nextState).toBe(state);
});

test("typing after a failure goes back to editing and clears the failure", () => {
  const edits = walk.edges.filter(
    ({ state, event }) => state.value === "failed" && event.type === "edit"
  );

  expect(edits.length).toBeGreaterThan(0);

  for (const { nextState } of edits) {
    expect(nextState.value).toBe("editing");
    expect(nextState.context.failure).toBeNull();
  }
});
