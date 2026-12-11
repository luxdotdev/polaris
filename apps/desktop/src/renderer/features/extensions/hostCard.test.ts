import { expect, test } from "bun:test";
import { ConnectionState } from "@polaris/protocol";
import { walkMachine } from "@polaris/view-state/testing";
import { HOST_CARD_START, hostCardAfter, hostCardMachine } from "./hostCard.ts";

const EVENTS = ConnectionState.literals.flatMap((state) =>
  [true, false].map((capable) => ({ type: "connection" as const, state, capable }))
);

const showsPairings = (card: string) => card === "pairings" || card === "held";

const walk = walkMachine(hostCardMachine, { events: EVENTS });

test("every card is reachable", () => {
  expect(walk.states.map((s) => s.value).toSorted()).toEqual([
    "held",
    "notConnected",
    "pairings",
    "tooOld",
  ]);
});

test("the pairings card, and its reveal, outlive only a reconnect blip or a capable reconnect", () => {
  for (const { state, event, nextState } of walk.edges) {
    const kept = showsPairings(state.value) && showsPairings(nextState.value);

    const blipOrBack =
      event.state === "reconnecting" || (event.state === "connected" && event.capable);

    expect({ from: state.value, event, kept }).toEqual({
      from: state.value,
      event,
      kept: showsPairings(state.value) && blipOrBack,
    });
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
  const connected = hostCardAfter(HOST_CARD_START, { state: "connected", capable: true });

  expect(hostCardAfter(connected, { state: "connected", capable: true })).toBe(connected);
});
