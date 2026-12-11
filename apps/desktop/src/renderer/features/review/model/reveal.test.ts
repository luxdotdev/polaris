import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { EventFromLogic } from "xstate";
import { revealMachine } from "./reveal.ts";

type RevealEvent = EventFromLogic<typeof revealMachine>;

const at = (nonce: number) => ({ path: "src/serve.ts", side: "new" as const, line: 4, nonce });

// Two requests and a reply to each, so a reply to the replaced one is offered in every state.
const EVENTS: ReadonlyArray<RevealEvent> = [
  { type: "reveal", request: at(1) },
  { type: "reveal", request: at(2) },
  { type: "opened", nonce: 1 },
  { type: "opened", nonce: 2 },
  { type: "scrolled", nonce: 1 },
  { type: "scrolled", nonce: 2 },
];

const walk = walkMachine(revealMachine, { events: EVENTS });

test("every reachable state is visited: idle, and asked and opened for each request", () => {
  const seen = walk.states.map((s) => `${String(s.value)}:${s.context.request?.nonce ?? "-"}`);

  expect(seen.toSorted()).toEqual(["asked:1", "asked:2", "idle:-", "opened:1", "opened:2"]);
});

test("a request ends once its diff scrolled, so nothing is left to replay on the next mount", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "scrolled" || state.context.request?.nonce !== event.nonce) continue;

    expect([nextState.value, nextState.context.request]).toEqual(["idle", null]);
  }

  for (const s of walk.states) if (s.matches("idle")) expect(s.context.request).toBeNull();
});

test("a reply for a request that was replaced or already done changes nothing", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type === "reveal" || state.context.request?.nonce === event.nonce) continue;

    expect(nextState).toBe(state);
  }
});

test("a new request always waits to be opened, whatever the last one reached", () => {
  for (const { event, nextState } of walk.edges) {
    if (event.type !== "reveal") continue;

    expect([nextState.value, nextState.context.request]).toEqual(["asked", event.request]);
  }
});
