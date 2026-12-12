import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { Predicate } from "effect";
import type { ActionId, PillKind } from "./model.ts";
import { noteOf, type PopoverNote, popoverMachine, type PopoverSnapshot } from "./popover.ts";

type PopoverEvent = Parameters<typeof popoverMachine.transition>[1];

const IDS: readonly ActionId[] = ["restart", "check-again", "trust"];

const KINDS: readonly PillKind[] = ["crashed", "prerequisite"];

const EVENTS: readonly PopoverEvent[] = [
  { type: "open" },
  { type: "close" },
  ...IDS.flatMap((id) => KINDS.map((kind): PopoverEvent => ({ type: "run", id, kind }))),
  ...IDS.flatMap((id): PopoverEvent[] => [
    { type: "settled", ok: true, id },
    { type: "settled", ok: false, id, text: "Couldn't restart." },
  ]),
];

// Three openings are enough for a reply to land in an opening after the one it was run in.
const walk = walkMachine(popoverMachine, {
  events: EVENTS,
  eventsIn: (s) => (s.context.opening >= 3 ? EVENTS.filter((e) => e.type !== "open") : EVENTS),
});

const isOpen = (s: PopoverSnapshot) => s.value === "open" || s.value === "running";

describe("the language popover's machine (05-8)", () => {
  test("reaches every step", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(
      new Set(["closed", "open", "running", "closedRunning"])
    );
  });

  test("a closed popover holds no note, so nothing shows on the next opening", () => {
    for (const s of walk.states) if (!isOpen(s)) expect(s.context.note).toBeNull();
  });

  test("an opening starts with no note", () => {
    for (const { state, event, nextState } of walk.edges)
      if (event.type === "open" && !isOpen(state)) expect(nextState.context.note).toBeNull();
  });

  test("a reply from an earlier opening only ends the run: it neither closes nor leaves a note", () => {
    let seen = 0;

    for (const { state, event, nextState } of walk.edges) {
      const run = state.context.running;

      if (event.type !== "settled" || state.value !== "running" || run === null) continue;

      if (run.opening === state.context.opening) continue;

      seen++;
      expect([nextState.value, nextState.context.note]).toEqual(["open", null]);
    }

    expect(seen).toBeGreaterThan(0);
  });

  test("a note is about the kind its action ran under, and only an answered action leaves one", () => {
    for (const { state, event, nextState } of walk.edges) {
      const note = nextState.context.note;

      if (note === null || state.context.note === note) continue;
      expect(event.type).toBe("settled");
      expect<PillKind | undefined>(note.kind).toBe(state.context.running?.kind);
      expect(note.tag === "failed").toBe(event.type === "settled" && !event.ok);
    }
  });

  test("one action at a time: run is taken only in an idle, open popover", () => {
    for (const { state, event, nextState } of walk.edges)
      if (event.type === "run") expect(nextState !== state).toBe(state.value === "open");
  });

  test("a hand-off row that succeeds in its own opening closes the popover", () => {
    for (const { state, event, nextState } of walk.edges) {
      const run = state.context.running;

      if (event.type !== "settled" || !event.ok || state.value !== "running" || run === null)
        continue;
      const own = run.opening === state.context.opening;
      const handsOff = event.id !== "restart" && event.id !== "check-again";

      expect(nextState.value === "closed").toBe(own && handsOff);
    }
  });
});

const NOTES: readonly (PopoverNote | null)[] = [
  null,
  { tag: "checked", kind: "crashed" },
  { tag: "checked", kind: "prerequisite" },
  { tag: "failed", kind: "crashed", text: "Couldn't restart." },
  { tag: "failed", kind: "crashed", text: "The server crashed." },
];

test("the note shows exactly under its own kind, and never repeats what the view says", () => {
  forEveryCombination(
    { given: NOTES, kind: KINDS, why: ["The server crashed.", "Other."] },
    ({ given, kind, why }) => {
      const view = noteOf(given, { kind, why, stderr: null });
      const shown = given !== null && given.kind === kind;

      expect(Predicate.isTagged(view, "Checked")).toBe(shown && given?.tag === "checked");
      expect(Predicate.isTagged(view, "Failed")).toBe(
        shown && given?.tag === "failed" && !why.includes(given.text)
      );

      if (Predicate.isTagged(view, "Checked"))
        expect(view.text.startsWith("Still not found")).toBe(kind === "prerequisite");
    }
  );
});
