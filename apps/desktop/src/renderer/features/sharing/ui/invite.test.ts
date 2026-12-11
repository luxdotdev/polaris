import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { isUnhandled, transition } from "xstate";
import { type InviteEvent, inviteIdle, inviteMachine, type InviteSnapshot } from "./invite.ts";

const TARGET = { hostKey: "shared-octo", sessionId: "s9" };

const EVENTS: ReadonlyArray<InviteEvent> = [
  { type: "accept" },
  { type: "accepted", target: TARGET },
  { type: "acceptFailed", message: "nope" },
  { type: "listed", here: true },
  { type: "listed", here: false },
  { type: "timedOut" },
  { type: "moved" },
  { type: "decline" },
  { type: "declined" },
  { type: "declineFailed", message: "nope" },
];

const walk = walkMachine(inviteMachine, { events: EVENTS });

const ANSWERS = new Set(["accept", "decline"]);

/** Whether the machine takes `event` in `state`, as the store's `send` decides: the runner requests only then. */
const takes = (state: InviteSnapshot, event: InviteEvent) =>
  !isUnhandled(state, transition(inviteMachine, state, event));

const opens = (actions: ReadonlyArray<unknown>) => JSON.stringify(actions).includes('"open"');

describe("inviteMachine graph walk (14-8)", () => {
  test("reaches every state", () => {
    expect([...new Set(walk.states.map((s) => String(s.value)))].toSorted()).toEqual([
      "accepting",
      "declined",
      "declining",
      "failed",
      "idle",
      "left",
      "opened",
      "unlisted",
      "waiting",
    ]);
  });

  test("Open and Decline start a request only from idle or after a failure, so a second press sends nothing", () => {
    for (const state of walk.states)
      for (const event of EVENTS)
        if (ANSWERS.has(event.type)) expect(takes(state, event)).toBe(inviteIdle(state));
  });

  test("the session opens only once its Host lists and the user is still where they pressed Open", () => {
    for (const { event, actions } of walk.edges) {
      if (!opens(actions)) continue;

      expect(event).toEqual({ type: "listed", here: true });
    }

    expect(walk.edges.some((e) => opens(e.actions))).toBe(true);
  });

  test("a late listing after the wait ran out, or after the user moved, never opens", () => {
    for (const { state, event, actions } of walk.edges) {
      if (state.value === "waiting" && event.type === "listed" && !event.here)
        expect(opens(actions)).toBe(false);

      if (state.value === "unlisted" || state.value === "left") expect(opens(actions)).toBe(false);

      if (event.type === "moved") expect(opens(actions)).toBe(false);
    }
  });
});
