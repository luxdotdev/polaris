import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { Predicate } from "effect";
import { describe, expect, test } from "bun:test";
import type { EventFromLogic } from "xstate";
import { COPY_LIMIT } from "./model.ts";
import { footerOf, footerText, hexNoteMachine, type HexNoteSnapshot } from "./note.ts";

type NoteEvent = EventFromLogic<typeof hexNoteMachine>;

/** Two copies, so an outcome for the other one is tried in every state. */
const EVENTS: ReadonlyArray<NoteEvent> = [
  { type: "select" },
  { type: "badOffset" },
  ...[1, 2].flatMap((attempt): ReadonlyArray<NoteEvent> => [
    { type: "copy", attempt, as: "hex" },
    { type: "copy", attempt, as: "text" },
    { type: "copied", attempt },
    { type: "copyFailed", attempt },
  ]),
];

const walk = walkMachine(hexNoteMachine, { events: EVENTS });

describe("the hex viewer's note, over every reachable state", () => {
  test("it reaches every note", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(
      new Set(["quiet", "copying", "copied", "copyFailed", "badOffset"])
    );
  });

  test("any selection clears the note, a copy in flight included", () => {
    for (const { event, nextState } of walk.edges)
      if (event.type === "select") expect(nextState.value).toBe("quiet");
  });

  test("an outcome lands only on the copy in flight it answers", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "copied" && event.type !== "copyFailed") continue;
      const lands = state.value === "copying" && state.context.attempt === event.attempt;

      expect(nextState.value).toBe(lands ? event.type : state.value);
    }
  });

  test("a second copy never starts while one is in flight", () => {
    for (const { state, event, nextState } of walk.edges)
      if (state.value === "copying" && event.type === "copy") expect(nextState).toBe(state);
  });
});

const snapshotIn = (value: HexNoteSnapshot["value"]) => {
  const found = walk.states.find((s) => s.value === value);

  if (found === undefined) throw new Error(`no ${value} state`);

  return found;
};

test("the footer shows the selection exactly when nothing is noted, and the copy limit only with it", () => {
  forEveryCombination(
    {
      note: ["quiet", "copying", "copied", "copyFailed", "badOffset"] as const,
      count: [0, 1, COPY_LIMIT, COPY_LIMIT + 1],
    },
    ({ note, count }) => {
      const footer = footerOf({ note: snapshotIn(note), count, cursor: 1 });
      const text = footerText(footer, 64);

      expect(Predicate.isTagged(footer, "Selection")).toBe(note === "quiet" && count > 0);
      expect(Predicate.isTagged(footer, "Nothing")).toBe(note === "quiet" && count === 0);
      expect(text.includes("Copy up to 1 MiB")).toBe(note === "quiet" && count > COPY_LIMIT);
      expect(text.includes("selected")).toBe(note === "quiet");
    }
  );
});
