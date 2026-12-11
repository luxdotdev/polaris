import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { draftMachine, shownDraft } from "./filterDraft.ts";

const EVENTS = [
  { type: "type", text: "", applied: "" },
  { type: "type", text: "a = 1", applied: "" },
  { type: "type", text: "a = 1 ", applied: "a = 1" },
  { type: "type", text: "b = 2", applied: "a = 1" },
  { type: "revert" },
] as const;

const walk = walkMachine(draftMachine, { events: [...EVENTS] });

const APPLIED = ["", "a = 1", "b = 2"];

test("both states are reachable", () => {
  expect(new Set(walk.states.map((s) => s.value))).toEqual(new Set(["clean", "pending"]));
});

test("the well says '↵ to filter' exactly when its text differs from the filter applied now", () => {
  for (const state of walk.states)
    for (const applied of APPLIED) {
      const shown = shownDraft(state, applied);

      expect(shown.pending).toBe(shown.text.trim() !== applied.trim());

      // A draft typed over another filter never shows: the well shows the applied one.
      if (state.context.applied !== applied)
        expect(shown).toEqual({ text: applied, pending: false });
    }
});

test("the machine is pending exactly when its draft differs from the filter it was typed over", () => {
  for (const state of walk.states)
    expect(state.value === "pending").toBe(
      state.context.draft.trim() !== state.context.applied.trim()
    );
});

test("esc puts back the filter the draft was typed over, and only a pending draft takes it", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "revert") continue;

    if (state.value === "clean") expect(nextState).toBe(state);
    else expect(nextState.context.draft).toBe(state.context.applied);
  }
});
