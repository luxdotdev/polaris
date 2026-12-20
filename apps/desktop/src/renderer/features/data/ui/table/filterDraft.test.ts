import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { FIXTURE_SESSIONS } from "../../preview/fixtures.ts";
import { dropTab } from "./edits/store.ts";
import {
  clearDrafts,
  draftKey,
  draftMachine,
  draftOf,
  shownDraft,
  typeDraft,
} from "./filterDraft.ts";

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

      // The draft shows over the filter it was typed on; over any other, the applied one does.
      expect(shown.text).toBe(state.context.applied === applied ? state.context.draft : applied);
    }
});

test("the machine is pending exactly when its draft differs from the filter it was typed over", () => {
  for (const state of walk.states)
    expect(state.value === "pending").toBe(
      state.context.draft.trim() !== state.context.applied.trim()
    );
});

test("esc puts back the filter the draft was typed over, a draft of only spaces too", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "revert") continue;

    expect([nextState.value, nextState.context]).toEqual([
      "clean",
      { applied: state.context.applied, draft: state.context.applied },
    ]);
  }
});

test("closing a tab drops its draft, so a tab opened again under its id starts clean", () => {
  const at = { hostKey: "local", sessionId: FIXTURE_SESSIONS.overdue.id };
  const key = draftKey(at, "t");

  typeDraft(key, "status = 'paid'", "");
  dropTab(at, "t");
  expect(draftOf(key).context.draft).toBe("");
  clearDrafts();
});
