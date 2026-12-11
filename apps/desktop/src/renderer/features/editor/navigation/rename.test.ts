import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { renameMachine } from "./rename.ts";

const EVENTS = [
  { type: "edit" },
  { type: "submit", attempt: 1 },
  { type: "submit", attempt: 2 },
  { type: "answer", attempt: 1, runnable: true },
  { type: "answer", attempt: 1, runnable: false },
  { type: "answer", attempt: 2, runnable: true },
  { type: "answer", attempt: 2, runnable: false },
  { type: "cancel" },
  { type: "blur" },
] as const;

const walk = walkMachine(renameMachine, { events: [...EVENTS] });

test("every phase of the field is reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(
    new Set(["editing", "asking", "none", "handedOn", "cancelled"])
  );
});

test("a rename is handed on only from an ask, by the answer to that ask", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (nextState.value !== "handedOn" || state.value === "handedOn") continue;

    expect([state.value, event.type]).toEqual(["asking", "answer"]);
    expect(event.type === "answer" && event.attempt).toBe(state.context.attempt);
  }
});

test("a cancelled or handed-on field takes nothing more", () => {
  for (const { state, nextState } of walk.edges)
    if (state.status === "done") expect(nextState).toBe(state);
});

test("↵ while asking starts no second ask", () => {
  for (const { state, event, nextState } of walk.edges)
    if (state.value === "asking" && event.type === "submit") expect(nextState).toBe(state);
});

test("esc closes the field in every phase it is open", () => {
  for (const { state, event, nextState } of walk.edges)
    if (state.status !== "done" && event.type === "cancel")
      expect(nextState.value).toBe("cancelled");
});
