import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { type StagingEvent, stagingMachine } from "./staging.ts";

const EVENTS: ReadonlyArray<StagingEvent> = [
  { type: "open", harness: "codex" },
  { type: "open", harness: "claude" },
  { type: "stage", patch: { model: "gpt-6.1-luna" } },
  { type: "stage", patch: { effort: "high" } },
  { type: "stage", patch: { serviceTier: "priority" } },
  { type: "close" },
  { type: "escape" },
  { type: "switch", harness: "codex" },
  { type: "switch", harness: "claude" },
];

const walk = walkMachine(stagingMachine, { events: EVENTS });

const staged = (s: (typeof walk.states)[number]) => Object.keys(s.context.staged).length > 0;

describe("stagingMachine graph walk (06-12)", () => {
  test("picks are staged only while the card is open", () => {
    for (const state of walk.states)
      if (state.value === "closed") expect(staged(state)).toBe(false);
  });

  test("a send leaves exactly on a close or a switch to another Harness with picks staged", () => {
    for (const { state, event, actions } of walk.edges) {
      const leaves =
        state.value === "open" &&
        staged(state) &&
        (event.type === "close" ||
          (event.type === "switch" && event.harness !== state.context.harness));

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

  test("after a close, an Escape or a switch nothing is staged, and a switch stays open", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "open") continue;

      if (event.type === "close" || event.type === "escape")
        expect([nextState.value, staged(nextState)]).toEqual(["closed", false]);

      if (event.type === "switch" && event.harness !== state.context.harness)
        expect([nextState.value, nextState.context.harness, staged(nextState)]).toEqual([
          "open",
          event.harness,
          false,
        ]);
    }
  });

  test("a stage keeps the fields it doesn't name", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "open" || event.type !== "stage") continue;

      expect(nextState.context.staged).toEqual({ ...state.context.staged, ...event.patch });
    }
  });
});
