/** The Visualization card's machine (12-4), walked through every reachable state. */
import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { type CardEvent, cardMachine } from "./card.ts";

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

const settles = (actions: ReadonlyArray<{ readonly type: string }>) =>
  actions.filter((action) => action.type === "linkSettled").length;

test("a revised or stopped card never asks about a link", () => {
  for (const { value, context } of walk.states)
    if (value === "revised" || value === "stopped")
      expect([value, context.link]).toEqual([value, null]);
});

test("a link question that closes, however it closes, tells linkConfirms exactly once", () => {
  for (const { state, event, nextState, actions } of walk.edges) {
    const closed = state.context.link !== null && nextState.context.link === null;

    expect({ event, settled: settles(actions) }).toEqual({ event, settled: closed ? 1 : 0 });
  }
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
});
