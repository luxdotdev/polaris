import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { EventFromLogic } from "xstate";
import { drawMachine } from "./drawCheck.ts";

type DrawEvent = EventFromLogic<typeof drawMachine>;

const deadlines = [1, 2].flatMap((round) =>
  [0, 1].flatMap((attempt) =>
    [true, false].flatMap((drawn) =>
      [true, false].map((instance): DrawEvent => ({
        type: "deadline",
        // SAFETY: the loop yields only 1 and 2.
        round: round as 1 | 2,
        attempt,
        drawn,
        instance,
      }))
    )
  )
);

const EVENTS: ReadonlyArray<DrawEvent> = [
  { type: "sync", count: 0, active: true },
  { type: "sync", count: 3, active: true },
  { type: "sync", count: 5, active: true },
  { type: "sync", count: 3, active: false },
  { type: "rendered" },
  { type: "retry" },
  ...deadlines,
];

// Try again bumps the attempt without bound: past the second, offer only what doesn't retry.
/** The same state and context: a handled event that changes nothing (the store keeps the snapshot). */
const same = (a: { readonly value: unknown; readonly context: unknown }, b: typeof a) =>
  JSON.stringify([a.value, a.context]) === JSON.stringify([b.value, b.context]);

const walk = walkMachine(drawMachine, {
  events: EVENTS,
  eventsIn: (s) => (s.context.attempt >= 1 ? EVENTS.filter((e) => e.type !== "retry") : EVENTS),
});

test("every state is reached, both rounds of the check among them", () => {
  const seen = new Set(walk.states.map((s) => `${String(s.value)}:${s.context.round}`));

  for (const state of ["idle:1", "hidden:1", "checking:1", "checking:2", "drawn:1", "undrawn:2"])
    expect(seen).toContain(state);
});

test("a new batch never restarts a running check: only hiding or emptying the pane leaves it", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "sync" || !state.matches("checking")) continue;

    const leaves = !event.active || event.count === 0;

    expect(same(nextState, state)).toBe(!leaves);
  }
});

test("a draw Pierre reports settles a check or a false alarm, and nothing else", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "rendered") continue;

    const settles = state.matches("checking") || state.matches("undrawn");

    expect(nextState.matches("drawn")).toBe(settles || state.matches("drawn"));

    if (!settles) expect(same(nextState, state)).toBe(true);
  }
});

test("files are sent again exactly when the first check finds an instance that drew nothing", () => {
  for (const { state, event, nextState, actions } of walk.edges) {
    const resent = actions.some((a) => a.type === "resend");

    const mine =
      event.type === "deadline" &&
      state.matches("checking") &&
      event.round === state.context.round &&
      event.attempt === state.context.attempt;

    expect(resent).toBe(mine && !event.drawn && event.instance && state.context.round === 1);

    if (resent) expect([nextState.value, nextState.context.round]).toEqual(["checking", 2]);
  }
});

test("the pane says the diff didn't draw only after a check of its own attempt drew nothing", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (!nextState.matches("undrawn") || state.matches("undrawn")) continue;

    expect(event.type).toBe("deadline");

    if (event.type !== "deadline") continue;
    expect(event.drawn).toBe(false);
    expect([event.round, event.attempt]).toEqual([state.context.round, state.context.attempt]);
    expect(state.context.round === 2 || !event.instance).toBe(true);
  }
});

test("a deadline from another round or attempt changes nothing", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "deadline") continue;

    if (event.round === state.context.round && event.attempt === state.context.attempt) continue;

    expect(same(nextState, state)).toBe(true);
  }
});

test("hidden under a Schema Diff no check runs, and showing it again checks afresh", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type === "sync" && !event.active) expect(nextState.matches("hidden")).toBe(true);

    if (state.matches("hidden") && event.type === "sync" && event.active && event.count > 0)
      expect([nextState.value, nextState.context.round]).toEqual(["checking", 1]);
  }
});

test("Try again checks a fresh CodeView: the next attempt, first round", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "retry") continue;

    if (!state.matches("undrawn")) {
      expect(same(nextState, state)).toBe(true);
      continue;
    }

    expect(nextState.value).toBe("checking");
    expect(nextState.context).toEqual({ attempt: state.context.attempt + 1, round: 1 });
  }
});
