import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import type { BrowserTabId } from "../../../shared/browserContract.ts";
import { type BarEvent, barMachine, targetOf } from "./bar.ts";

// SAFETY: test ids.
const A = "a" as BrowserTabId;

// SAFETY: test ids.
const B = "b" as BrowserTabId;

/** Two attempts: a late answer of the first can land while the second is waited on. */
const ATTEMPTS = [1, 2];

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
  ...ATTEMPTS.flatMap((attempt) => [
    { type: "submit" as const, attempt },
    ...[true, false].map((ok) => ({ type: "answered" as const, attempt, ok })),
    { type: "pick.end" as const, attempt },
  ]),
  { type: "pick.cancel" },
  ...[A, B].flatMap((tabId) => [
    ...ATTEMPTS.map((attempt) => ({ type: "pick.start" as const, tabId, attempt })),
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
      walk.states.some((s) => s.context.picking?.on === B && s.context.devtools.length === 2)
    ).toBe(true);
    expect(
      walk.states.some((s) => s.context.sent?.attempt === 2 && s.context.failed !== null)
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
    for (const { state, event, nextState } of walk.edges) {
      const { picking, active, driving } = nextState.context;

      expect(picking === null || picking.on === active).toBe(true);
      expect(picking === null || !driving.includes(picking.on)).toBe(true);

      // A pick asked for in a driven tab is refused outright.
      if (event.type === "pick.start" && state.context.driving.includes(event.tabId))
        expect(nextState.context).toEqual(state.context);

      if (event.type === "pick.start" && nextState.context !== state.context)
        expect(picking).toEqual({ attempt: event.attempt, on: event.tabId });
    }

    expect(
      walk.edges.some((e) => e.event.type === "pick.start" && e.state.context.driving.length > 0)
    ).toBe(true);
  });

  test("a pick's end ends only its own pick: an older pick's late end leaves a newer one on", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "pick.end") continue;
      const own = state.context.picking?.attempt === event.attempt;

      expect(nextState.context.picking).toEqual(own ? null : state.context.picking);
    }
  });

  test("a pick is cancelled with main exactly when the user cancels it or an agent takes its tab", () => {
    for (const { state, event, nextState, actions } of walk.edges) {
      const cancels: ReadonlyArray<unknown> = emittedOf(actions).filter(
        (e) => e.type === "cancelPick"
      );

      const { picking } = state.context;

      const taken =
        event.type === "tabs" &&
        picking !== null &&
        picking.on === event.active &&
        event.driving.includes(picking.on);

      const cancelled = event.type === "pick.cancel" && picking !== null;

      expect(cancels).toEqual(
        taken || cancelled ? [{ type: "cancelPick", tabId: picking?.on }] : []
      );

      if (event.type === "pick.cancel") expect(nextState.context.picking).toBeNull();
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

  test("leaving the bar clears its draft and failure and stops waiting on its ↵; typing clears the failure", () => {
    for (const { event, nextState } of walk.edges) {
      const { draft, failed, sent, adding } = nextState.context;

      if (event.type === "leave")
        expect([draft, failed, sent, adding]).toEqual([null, null, null, false]);

      if (event.type === "edit") {
        expect([failed, sent]).toEqual([null, null]);
        expect(draft?.text).toBe(event.text);
      }
    }
  });

  test("↵ waits on the draft's target; only that ↵'s answer counts, and only while the bar acts on it", () => {
    for (const { state, event, nextState } of walk.edges) {
      const before = state.context;
      const after = nextState.context;

      if (event.type === "submit")
        expect(after.sent).toEqual(
          before.draft === null ? before.sent : { attempt: event.attempt, on: before.draft.on }
        );

      if (event.type !== "answered") continue;
      const { sent } = before;

      if (sent === null || sent.attempt !== event.attempt) {
        expect(after).toEqual(before);
        continue;
      }

      expect(after.sent).toBeNull();
      const here = sent.on === targetOf(before);

      if (!here) expect({ ...after, sent: before.sent }).toEqual(before);
      else if (event.ok)
        expect([after.draft, after.failed, after.adding]).toEqual([null, null, false]);
      else expect([after.failed, after.draft]).toEqual([sent.on, before.draft]);
    }
  });
});
