import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { transition } from "xstate";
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

  test("an open card always has the pointer or keyboard focus holding it, so it can close", () => {
    for (const s of walk.states) {
      if (s.value !== "open") continue;
      const { over, keyboard, onCard } = s.context;

      expect(over || keyboard || onCard).toBe(true);
    }
  });

  test("in its grace, the pointer back on the trigger or the card keeps the card open", () => {
    let seen = 0;

    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "closing" || (event.type !== "enter" && event.type !== "cardEnter"))
        continue;
      seen += 1;

      expect(nextState.value).toBe("open");
    }

    expect(seen).toBeGreaterThan(0);
  });

  test("leaving after a press lets nothing but a fresh hover or focus open the card", () => {
    let seen = 0;

    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "suppressed" || event.type !== "leave") continue;
      seen += 1;
      const [late] = transition(hoverMachine, nextState, { type: "want", open: true });

      expect(late.value).toBe("closed");
    }

    expect(seen).toBeGreaterThan(0);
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

/** The card shows open and through its grace; closed and suppressed never. */
const SHOWN = { closed: false, open: true, closing: true, suppressed: false } as const;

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

        expect(hoverShown(snapshot, waiting, modal)).toBe(waiting && !modal && SHOWN[value]);
      }
    );
  });
});
