/** The Visualization card's machine (12-4), walked through every reachable state. */
import { createMachineStore } from "@polaris/view-state";
import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Predicate } from "effect";
import { type CardEvent, cardMachine, type CardState } from "./card.ts";

const EVENTS: ReadonlyArray<CardEvent> = [
  { type: "expand" },
  { type: "close" },
  { type: "revise" },
  { type: "reopen" },
  { type: "stop" },
  { type: "askLink", url: "https://example.com/a" },
  { type: "askLink", url: "https://example.com/b" },
  { type: "linkClosed", opened: true },
  { type: "linkClosed", opened: false },
];

const walk = walkMachine(cardMachine, { events: EVENTS });

/** What each step told `linkConfirms`: whether the link was opened, once per closed question. */
const settled = (actions: ReadonlyArray<unknown>) =>
  actions.flatMap((action) =>
    Predicate.hasProperty(action, "event") &&
    Predicate.hasProperty(action.event, "opened") &&
    Predicate.isBoolean(action.event.opened)
      ? [action.event.opened]
      : []
  );

/** Steps a fresh card through `events`, as the conversation's store does. */
const after = (events: ReadonlyArray<CardEvent>) => {
  const store = createMachineStore(cardMachine);

  for (const event of events) store.send("card", event);

  return store.get("card");
};

test("every state is reached: inline, expanded, revised below and stopped", () => {
  expect(new Set(walk.states.map(({ value }) => value))).toEqual(
    new Set<CardState>(["inline", "expanded", "revised", "stopped"])
  );
});

test("a revised or stopped card never asks about a link", () => {
  expect(walk.states.some(({ context }) => context.link !== null)).toBe(true);

  for (const { value, context } of walk.states)
    if (value === "revised" || value === "stopped")
      expect([value, context.link]).toEqual([value, null]);
});

test("a frame that loads a second page stops its card, inline or expanded", () => {
  const stops = walk.edges.filter(
    ({ state, event }) =>
      event.type === "stop" && (state.value === "inline" || state.value === "expanded")
  );

  expect(new Set(stops.map(({ state }) => state.value))).toEqual(new Set(["inline", "expanded"]));

  for (const { nextState } of stops)
    expect([nextState.value, nextState.context.stopped]).toEqual(["stopped", true]);
});

test("a stopped card stays stopped: revised and opened again, it never draws its frame", () => {
  for (const { value, context } of walk.states)
    if (value !== "revised") expect([value, context.stopped]).toEqual([value, value === "stopped"]);

  for (const { state, event, nextState } of walk.edges)
    if (state.value === "revised" && event.type === "reopen")
      expect([state.context.stopped, nextState.value]).toEqual([
        state.context.stopped,
        state.context.stopped ? "stopped" : "inline",
      ]);

  expect(after([{ type: "stop" }, { type: "revise" }, { type: "reopen" }]).value).toBe("stopped");
});

test("a link question that closes, however it closes, tells linkConfirms once, and how", () => {
  const closers = new Set<CardEvent["type"]>();

  for (const { state, event, nextState, actions } of walk.edges) {
    const closed = state.context.link !== null && nextState.context.link === null;

    if (closed) closers.add(event.type);
    const opened = event.type === "linkClosed" && event.opened;

    expect({ event, settled: settled(actions) }).toEqual({
      event,
      settled: closed ? [opened] : [],
    });
  }

  for (const type of ["linkClosed", "revise", "stop"] as const)
    expect([type, closers.has(type)]).toEqual([type, true]);
});

test("only Expand opens the full window, and opening a revised card again never does", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (nextState.value !== "expanded" || state.value === "expanded") continue;

    expect([state.value, event.type]).toEqual(["inline", "expand"]);
  }

  const reopened = walk.edges.filter(
    ({ state, event }) => state.value === "revised" && event.type === "reopen"
  );

  expect(reopened.length).toBeGreaterThan(0);

  for (const { nextState } of reopened) expect(nextState.value).not.toBe("expanded");
});

test("a card opened again after it was revised stays open", () => {
  for (const { state, event, nextState } of walk.edges)
    if (state.context.reopened && event.type === "revise")
      expect(nextState.value).not.toBe("revised");

  expect(after([{ type: "revise" }, { type: "reopen" }, { type: "revise" }]).value).toBe("inline");
});
