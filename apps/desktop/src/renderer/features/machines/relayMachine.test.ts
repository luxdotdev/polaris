import { createMachineStore } from "@polaris/view-state";
import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { RelayRouteView } from "../../../shared/linkedDevicesContract.ts";
import { route } from "../devices/fixture.testing.ts";
import {
  CONNECTING_POLLS,
  isOwnRelay,
  type RelayEvent,
  relayRouteMachine,
  relayRowOf,
} from "./relayMachine.ts";

const base = await route("off");

const ROUTES: ReadonlyArray<RelayRouteView> = [
  base,
  { ...base, url: "wss://mine.dev/v1" },
  { ...base, state: "on", url: "wss://mine.dev/v1" },
  { ...base, state: "on", url: "wss://mine.dev/v1", connected: false },
];

const ANSWERS = [1, 2, 3].flatMap((attempt): ReadonlyArray<RelayEvent> => [
  ...ROUTES.flatMap((route): ReadonlyArray<RelayEvent> => [
    { type: "answered", attempt, route, linked: 1 },
    { type: "changed", attempt, route },
  ]),
  { type: "failed", attempt, message: "refused" },
  { type: "refused", attempt },
]);

const STARTS: ReadonlyArray<RelayEvent> = [
  { type: "read" },
  { type: "poll" },
  { type: "change" },
  { type: "useCloud" },
  { type: "leave" },
];

const EDITS: ReadonlyArray<RelayEvent> = [
  { type: "own", own: true },
  { type: "draft", draft: "wss://typed.dev/v1" },
];

const walk = walkMachine(relayRouteMachine, {
  events: [...STARTS, ...EDITS, ...ANSWERS],
  // Past attempt 3 nothing new can start; the answers still arrive.
  eventsIn: (s) =>
    s.context.attempt >= 3 ? [...EDITS, ...ANSWERS] : [...STARTS, ...EDITS, ...ANSWERS],
});

const isAnswer = (e: RelayEvent): e is Extract<RelayEvent, { attempt: number }> => "attempt" in e;

test("an answer moves the row only for the read or change it answers", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (!isAnswer(event) || event.attempt === state.context.attempt) continue;

    expect(nextState).toBe(state);
  }
});

test("every route the host answers re-seeds the choice: the field is the host's own relay or empty", () => {
  for (const { state, event, nextState } of walk.edges) {
    if ((event.type !== "answered" && event.type !== "changed") || nextState === state) continue;

    const { route, own, draft } = nextState.context;

    if (route === null) continue;
    expect(own).toBe(isOwnRelay(route.url));
    expect(draft).toBe(own ? (route.url ?? "") : "");
  }
});

test("a refused change puts the choice back as it was before it", () => {
  for (const { state, event, nextState } of walk.edges) {
    // What a refusal restores is noted as the change starts, whichever way it starts.
    if (state.value !== "changing" && nextState.value === "changing")
      expect(nextState.context.ownBefore).toBe(state.context.own);

    if (event.type !== "refused" || nextState === state) continue;

    expect(nextState.context.own).toBe(state.context.ownBefore);
  }

  expect(walk.edges.some((e) => e.event.type === "refused" && e.nextState !== e.state)).toBe(true);
});

test("the row is busy exactly while a change is in flight, and failed only after a failed first read", () => {
  for (const snapshot of walk.states) {
    const row = relayRowOf(snapshot);

    expect(row.kind === "shown" && row.busy).toBe(snapshot.value === "changing");
    expect(row.kind === "failed").toBe(snapshot.value === "failed");

    if (row.kind === "checking") expect(snapshot.context.route).toBeNull();
  }
});

test("the choice and the field change only while the route is off and nothing is in flight", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "own" && event.type !== "draft") continue;

    if (state.value !== "shown" || state.context.route?.state !== "off")
      expect(nextState.context).toEqual(state.context);
  }
});

test("a failed read again while connecting keeps the route on show, as it was", () => {
  const edges = walk.edges.filter(
    (e) =>
      e.state.value === "polling" &&
      e.event.type === "failed" &&
      e.event.attempt === e.state.context.attempt
  );

  expect(edges.length).toBeGreaterThan(0);

  for (const { state, nextState } of edges) {
    expect(nextState.value).toBe("shown");
    expect(nextState.context.route).toBe(state.context.route);
  }
});

test("a route that stays connecting is stalled only once its reads again run out", () => {
  const store = createMachineStore(relayRouteMachine);
  const connecting = { ...base, state: "on" as const, url: "wss://mine.dev/v1", connected: false };

  const answer = () => {
    const { attempt } = store.get("h").context;
    store.send("h", { type: "answered", attempt, route: connecting, linked: 0 });
  };

  store.send("h", { type: "read" });
  answer();

  for (let polls = 0; polls < CONNECTING_POLLS; polls++) {
    expect(relayRowOf(store.get("h"))).toEqual({ kind: "shown", busy: false, stalled: false });
    expect(store.send("h", { type: "poll" })).toBe(true);
    answer();
  }

  expect(relayRowOf(store.get("h"))).toEqual({ kind: "shown", busy: false, stalled: true });
  expect(store.send("h", { type: "poll" })).toBe(false);
});
