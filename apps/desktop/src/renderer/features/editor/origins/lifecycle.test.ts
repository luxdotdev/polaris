import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { type OriginsCardEvent, originsCardMachine } from "./lifecycle.ts";

const EVENTS: readonly OriginsCardEvent[] = [
  { type: "show" },
  { type: "hide" },
  { type: "keys" },
  { type: "hoverStart" },
  { type: "hoverEnd" },
  { type: "hoverFired" },
  { type: "cardEnter" },
  { type: "cardLeave" },
  { type: "graceFired" },
  { type: "closed" },
];

const walk = walkMachine(originsCardMachine, { events: EVENTS });

const types = (actions: ReadonlyArray<{ readonly type: string }>) => actions.map((a) => a.type);

const OPEN = new Set(["openHover", "openKeys", "closing"]);

const POINTER = new Set([
  "hoverStart",
  "hoverEnd",
  "cardEnter",
  "cardLeave",
  "hoverFired",
  "graceFired",
]);

describe("the Origins card's lifecycle machine (05-4)", () => {
  test("reaches every step", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(
      new Set(["idle", "hoverPending", "openHover", "openKeys", "closing"])
    );
  });

  test("a card opened from the keys ignores the pointer: it never closes or waits for it", () => {
    for (const { state, event, nextState, actions } of walk.edges)
      if (state.value === "openKeys" && POINTER.has(event.type)) {
        expect(nextState.value).toBe("openKeys");
        expect(types(actions)).toEqual([]);
      }
  });

  test("when the annotation goes, so do a pending hover and any card", () => {
    for (const { state, event, nextState, actions } of walk.edges)
      if (event.type === "hide") {
        expect(nextState.value).toBe("idle");
        expect(types(actions)).toContain("cancel");
        expect(types(actions).includes("close")).toBe(OPEN.has(String(state.value)));
      }
  });

  test("the card opens only from a hover that waited its time, or from ⌥B over an annotation", () => {
    for (const { state, event, actions } of walk.edges) {
      const opens = actions.filter((a) => a.type === "open");

      if (opens.length === 0) continue;

      expect(
        (event.type === "hoverFired" && state.value === "hoverPending") ||
          (event.type === "keys" && state.context.shown)
      ).toBe(true);
      expect<unknown>(opens.map((a) => ("event" in a ? a.event : null))).toEqual([
        { type: "open", focus: event.type === "keys" },
      ]);
    }
  });

  test("a timer that fires in another step does nothing", () => {
    for (const { state, event, nextState, actions } of walk.edges) {
      const own =
        (event.type === "hoverFired" && state.value === "hoverPending") ||
        (event.type === "graceFired" && state.value === "closing");

      if ((event.type === "hoverFired" || event.type === "graceFired") && !own) {
        expect(nextState.value).toBe(state.value);
        expect(types(actions)).toEqual([]);
      }
    }
  });

  test("a hover card closes only after the grace, and coming back keeps it", () => {
    for (const { state, event, nextState, actions } of walk.edges) {
      if (!types(actions).includes("close") || event.type === "hide") continue;

      expect([state.value, event.type]).toEqual(["closing", "graceFired"]);
      expect(nextState.value).toBe("idle");
    }
  });
});
