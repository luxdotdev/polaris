import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import type { BrowserTabId } from "../../../shared/browserContract.ts";
import { type BarEvent, barMachine, type BarTarget, targetOf } from "./bar.ts";

// SAFETY: test ids.
const A = "a" as BrowserTabId;

// SAFETY: test ids.
const B = "b" as BrowserTabId;

const TARGETS: ReadonlyArray<BarTarget> = ["new", A, B];

/** main's folds: each active tab, B alone or both, and A driven or not. */
const TABS: ReadonlyArray<BarEvent> = [null, A, B].flatMap((active) =>
  [[A, B], [B]].flatMap((ids) =>
    [[], [A]].map((driving) => ({ type: "tabs" as const, active, ids, driving }))
  )
);

const EVENTS: ReadonlyArray<BarEvent> = [
  ...TABS,
  { type: "add" },
  { type: "edit", text: "docs.example" },
  { type: "leave" },
  ...TARGETS.flatMap((on) => [true, false].map((ok) => ({ type: "answered" as const, on, ok }))),
  ...[A, B].flatMap((tabId) => [
    { type: "pick.start" as const, tabId },
    { type: "pick.end" as const, tabId },
    { type: "devtools" as const, tabId },
  ]),
];

const walk = walkMachine(barMachine, { events: EVENTS });

const emittedOf = (actions: ReadonlyArray<unknown>) =>
  actions.flatMap((a) => {
    // SAFETY: walkMachine's actions are XState action objects; emits carry the emitted event.
    const action = a as { readonly kind?: string; readonly event?: { readonly type: string } };

    return action.kind === "emit" && action.event !== undefined ? [action.event] : [];
  });

describe("barMachine graph walk (01-4)", () => {
  test("walks a real space: drafts, failures, picks and DevTools on both tabs", () => {
    expect(walk.states.length).toBeGreaterThan(100);
    expect(
      walk.states.some((s) => s.context.picking === B && s.context.devtools.length === 2)
    ).toBe(true);
  });

  test("a draft and a failure only ever belong to what the bar acts on now", () => {
    for (const { context } of walk.states) {
      const target = targetOf(context);

      expect(context.draft === null || context.draft.on === target).toBe(true);
      expect(context.failed === null || context.failed === target).toBe(true);
    }
  });

  test("pick mode is only ever in the active tab, and never in one an agent drives", () => {
    for (const { event, nextState } of walk.edges) {
      const { picking, active } = nextState.context;

      expect(picking === null || picking === active).toBe(true);

      if (event.type === "tabs" && picking !== null) expect(event.driving).not.toContain(picking);
    }
  });

  test("a pick is cancelled with main exactly when an agent takes the tab it's in", () => {
    for (const { state, event, actions } of walk.edges) {
      const cancels = emittedOf(actions).filter((e) => e.type === "cancelPick");
      const { picking } = state.context;

      const taken =
        event.type === "tabs" &&
        picking !== null &&
        picking === event.active &&
        event.driving.includes(picking);

      expect(cancels.length).toBe(taken ? 1 : 0);
    }
  });

  test("DevTools open per tab: the toggle asks main for the opposite of that tab's own state", () => {
    for (const { state, event, nextState, actions } of walk.edges) {
      const asked: ReadonlyArray<unknown> = emittedOf(actions).filter((e) => e.type === "devtools");

      if (event.type !== "devtools") {
        expect(asked).toEqual([]);
        continue;
      }

      const wasOpen = state.context.devtools.includes(event.tabId);

      expect(asked).toEqual([{ type: "devtools", tabId: event.tabId, open: !wasOpen }]);
      expect(nextState.context.devtools.includes(event.tabId)).toBe(!wasOpen);
    }
  });

  test("a closed tab's DevTools are forgotten", () => {
    for (const { event, nextState } of walk.edges)
      if (event.type === "tabs")
        for (const id of nextState.context.devtools) expect(event.ids).toContain(id);
  });

  test("leaving the bar clears its draft and failure, and an answer for another target changes nothing", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type === "leave")
        expect([nextState.context.draft, nextState.context.failed]).toEqual([null, null]);

      if (event.type === "answered" && event.on !== targetOf(state.context))
        expect(nextState.context).toEqual(state.context);
    }
  });
});
