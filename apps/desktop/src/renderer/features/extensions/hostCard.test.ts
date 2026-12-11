import { expect, test } from "bun:test";
import { ConnectionState } from "@polaris/protocol";
import { walkMachine } from "@polaris/view-state/testing";
import { HOST_CARD_START, hostCardAfter, hostCardMachine } from "./hostCard.ts";

const HOST_IDS = [null, "daemon-a", "daemon-b"] as const;

const EVENTS = ConnectionState.literals.flatMap((state) =>
  [true, false].flatMap((capable) =>
    HOST_IDS.map((hostId) => ({ type: "connection" as const, state, capable, hostId }))
  )
);

const showsPairings = (card: string) => card === "pairings" || card === "held";

// The mount count only grows; two snapshots are the same card when value and Daemon match.
const walk = walkMachine(hostCardMachine, {
  events: EVENTS,
  serialize: (s) => JSON.stringify([s.value, s.context.hostId]),
});

test("every card is reachable", () => {
  expect([...new Set(walk.states.map((s) => s.value))].toSorted()).toEqual([
    "held",
    "notConnected",
    "pairings",
    "tooOld",
  ]);
});

test("the mounted pairings card, and its reveal, outlive only a blip or a reconnect to the same Daemon", () => {
  for (const { state, event, nextState } of walk.edges) {
    const kept =
      showsPairings(state.value) &&
      showsPairings(nextState.value) &&
      nextState.context.mount === state.context.mount;

    const sameDaemon = state.context.hostId !== null && event.hostId === state.context.hostId;

    const blipOrBack =
      event.state === "reconnecting" ||
      (event.state === "connected" && event.capable && sameDaemon);

    expect({ from: state.value, bound: state.context.hostId, event, kept }).toEqual({
      from: state.value,
      bound: state.context.hostId,
      event,
      kept: showsPairings(state.value) && blipOrBack,
    });
  }
});

test("a pairings card is always bound to the Daemon it was shown for", () => {
  for (const { event, nextState } of walk.edges) {
    if (nextState.value === "pairings") expect(nextState.context.hostId).toBe(event.hostId);
  }
});

test("a Host never connected, or too old, shows no pairings while it reconnects", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.state === "reconnecting" && !showsPairings(state.value))
      expect(nextState.value).toBe("notConnected");

    if (event.state === "connected")
      expect(nextState.value).toBe(event.capable ? "pairings" : "tooOld");
  }
});

test("an unchanged card keeps its snapshot, so the page doesn't re-render in a loop", () => {
  const live = { state: "connected", capable: true, hostId: "daemon-a" } as const;
  const connected = hostCardAfter(HOST_CARD_START, live);

  expect(hostCardAfter(connected, live)).toBe(connected);
});
