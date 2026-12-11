import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { type HoverEvent, hoverMachine, hoverShown, type HoverSnapshot } from "./hover.ts";

const EVENTS: ReadonlyArray<HoverEvent> = [
  { type: "enter" },
  { type: "leave" },
  { type: "press" },
  { type: "focus", visible: true },
  { type: "focus", visible: false },
  { type: "blur" },
  { type: "cardEnter" },
  { type: "cardLeave" },
  { type: "want", open: true },
  { type: "want", open: false },
  { type: "elapsed" },
  { type: "gone" },
];

const walk = walkMachine(hoverMachine, { events: EVENTS });

const showing = (value: HoverSnapshot["value"]) => value === "open" || value === "closing";

describe("hoverMachine graph walk (07-4)", () => {
  test("reaches every state", () => {
    expect([...new Set(walk.states.map((s) => String(s.value)))].toSorted()).toEqual([
      "closed",
      "closing",
      "open",
      "suppressed",
    ]);
  });

  test("the card opens exactly when Radix asks and the pointer or keyboard focus invites it", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (showing(state.value) || !showing(nextState.value)) continue;
      const { over, keyboard } = state.context;

      expect(event).toEqual({ type: "want", open: true });
      expect(state.value).toBe("closed");
      expect(over || keyboard).toBe(true);
    }
  });

  test("nothing left to answer, or a modal, closes the card and forgets the pointer on it", () => {
    for (const { event, nextState } of walk.edges) {
      if (event.type !== "gone") continue;

      expect(nextState.value).toBe("closed");
      expect(nextState.context).toEqual({ over: false, keyboard: false, onCard: false });
    }
  });

  test("a closed card never remembers the pointer on it, so its grace can always close it", () => {
    for (const s of walk.states) if (!showing(s.value)) expect(s.context.onCard).toBe(false);
  });

  test("after a press only leaving the trigger ends the suppression, keyboard focus included", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "suppressed") continue;

      expect(showing(nextState.value)).toBe(false);

      if (nextState.value !== "suppressed") expect(["leave", "gone"]).toContain(event.type);
    }
  });

  test("the grace closes exactly when it runs out", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value === "closing" && nextState.value === "closed")
        expect(["elapsed", "want", "gone"]).toContain(event.type);

      if (event.type === "elapsed" && state.value === "closing")
        expect(nextState.value).toBe("closed");
    }
  });
});

describe("hoverShown (07-4)", () => {
  test("shown exactly when open or in its grace, something waits and no modal is up", () => {
    forEveryCombination(
      {
        value: ["closed", "open", "closing", "suppressed"] as const,
        waiting: [true, false],
        modal: [true, false],
      },
      ({ value, waiting, modal }) => {
        const snapshot = hoverMachine.resolveState({
          value,
          context: { over: true, keyboard: false, onCard: false },
        });

        expect(hoverShown(snapshot, waiting, modal)).toBe(waiting && !modal && showing(value));
      }
    );
  });
});
