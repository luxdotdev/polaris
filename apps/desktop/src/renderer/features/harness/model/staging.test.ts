import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { type StagingEvent, stagedOf, stagingMachine, shownOf } from "./staging.ts";

const EVENTS: ReadonlyArray<StagingEvent> = [
  { type: "open", harness: "codex" },
  { type: "open", harness: "claude" },
  { type: "stage", patch: { model: "gpt-6.1-luna" } },
  { type: "stage", patch: { effort: "high" } },
  { type: "stage", patch: { serviceTier: "priority" } },
  { type: "close" },
  { type: "escape" },
  { type: "switch" },
];

const walk = walkMachine(stagingMachine, { events: EVENTS });

const staged = (s: (typeof walk.states)[number]) => Object.keys(s.context.staged).length > 0;

describe("stagingMachine graph walk (06-12)", () => {
  test("picks are staged only while the card is open", () => {
    for (const state of walk.states)
      if (state.value === "closed") expect(staged(state)).toBe(false);
  });

  test("a send leaves exactly on a close or a header switch with picks staged", () => {
    for (const { state, event, actions } of walk.edges) {
      const leaves =
        state.value === "open" &&
        staged(state) &&
        (event.type === "close" || event.type === "switch");

      expect(actions.length).toBe(leaves ? 1 : 0);
    }
  });

  test("a send carries the picks and the Harness they were staged for", () => {
    for (const { state, actions } of walk.edges)
      for (const action of actions)
        expect(action).toMatchObject({
          event: {
            type: "send",
            harness: state.context.harness,
            staged: state.context.staged,
          },
        });
  });

  test("a close or an Escape closes with nothing staged; a switch stays open on the card's Harness", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "open") continue;

      if (event.type === "close" || event.type === "escape")
        expect([nextState.value, staged(nextState)]).toEqual(["closed", false]);

      if (event.type === "switch")
        expect([nextState.value, nextState.context.harness, staged(nextState)]).toEqual([
          "open",
          state.context.harness,
          false,
        ]);
    }
  });

  test("the card's Harness changing under it drops the picks without sending them", () => {
    let changes = 0;

    for (const { state, event, nextState, actions } of walk.edges) {
      if (state.value !== "open" || event.type !== "open") continue;

      if (event.harness === state.context.harness) {
        expect(nextState).toEqual(state);
        continue;
      }

      changes += 1;
      expect([nextState.value, nextState.context.harness, staged(nextState), actions]).toEqual([
        "open",
        event.harness,
        false,
        [],
      ]);
    }

    expect(changes).toBeGreaterThan(0);
  });

  test("a stage keeps the fields it doesn't name", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "open" || event.type !== "stage") continue;

      expect(nextState.context.staged).toEqual({ ...state.context.staged, ...event.patch });
    }
  });

  test("both states are reached, and open is reached from closed by opening", () => {
    expect(new Set(walk.states.map((state) => state.value))).toEqual(new Set(["closed", "open"]));

    for (const { state, event, nextState } of walk.edges)
      if (state.value === "closed" && event.type === "open")
        expect([nextState.value, nextState.context.harness, staged(nextState)]).toEqual([
          "open",
          event.harness,
          false,
        ]);
  });

  test("a closed card takes only an open, and an open one ignores a switch with nothing staged", () => {
    for (const { state, event, nextState } of walk.edges) {
      const ignored =
        state.value === "closed"
          ? event.type !== "open"
          : event.type === "switch" && !staged(state);

      if (ignored) expect(nextState).toEqual(state);
      else if (state.value === "closed") expect(nextState.value).toBe("open");
    }
  });
});

describe("what the card shows (06-12)", () => {
  const current = {
    model: "gpt-6.2-sol",
    effort: "medium",
    serviceTier: "default",
    daybreak: false,
  } as const;

  test("each staged field shows over the session's own, a null one included", () => {
    expect(shownOf({ effort: "high" }, current)).toEqual({ ...current, effort: "high" });
    expect(shownOf({ model: null, serviceTier: "priority", daybreak: true }, current)).toEqual({
      model: null,
      effort: "medium",
      serviceTier: "priority",
      daybreak: true,
    });
  });

  test("an open card's picks are staged; a closed card has none", () => {
    for (const state of walk.states)
      expect(stagedOf(state)).toEqual(state.value === "open" ? state.context.staged : {});

    expect(walk.states.some((state) => state.value === "open" && staged(state))).toBe(true);
  });
});
