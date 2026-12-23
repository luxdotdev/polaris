import { walkMachine } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { remoteAgentsMachine, type RouteEvent } from "./machine.ts";
import { OFF, ON } from "./preview/fixtures.ts";

const VIEWS = [OFF, ON, { ...ON, grant: ON.grant.filter((k) => k !== "start") }];

const ANSWERS = [1, 2, 3].flatMap((attempt): ReadonlyArray<RouteEvent> => [
  ...VIEWS.flatMap((view): ReadonlyArray<RouteEvent> => [
    { type: "answered", attempt, view },
    { type: "changed", attempt, view },
  ]),
  { type: "changed", attempt, view: null },
  { type: "readFailed", attempt, message: "refused" },
  { type: "turnOnFailed", attempt, message: "HostNameTaken" },
]);

const STARTS: ReadonlyArray<RouteEvent> = [
  { type: "read" },
  { type: "turnOn" },
  { type: "change" },
  { type: "leave" },
];

const walk = walkMachine(remoteAgentsMachine, {
  events: [...STARTS, ...ANSWERS],
  eventsIn: (s) => (s.context.attempt >= 3 ? ANSWERS : [...STARTS, ...ANSWERS]),
});

const isAnswer = (e: RouteEvent): e is Extract<RouteEvent, { attempt: number }> => "attempt" in e;

test("an answer lands only for the request it answers: a read sent before a change never does", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (isAnswer(event) && event.attempt !== state.context.attempt) expect(nextState).toBe(state);
  }

  expect(walk.edges.some((e) => e.state.value === "changing" && e.event.type === "answered")).toBe(
    true
  );
});

test("one request at a time: no read starts while a change or a turn-on is out", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "read" || (state.value !== "changing" && state.value !== "turningOn"))
      continue;

    expect(nextState).toBe(state);
  }
});

test("a route seen on clears a turn-on failure, so it can't come back when the route turns off", () => {
  for (const snapshot of walk.states) {
    if (snapshot.context.view?.state === "on") expect(snapshot.context.failure).toBeNull();
  }

  expect(walk.states.some((s) => s.context.failure !== null)).toBe(true);
});

test("a change starts only from a view a read of this visit answered (V-341)", () => {
  for (const { state, event, nextState } of walk.edges) {
    if (event.type !== "change" || nextState === state || nextState.value !== "changing") continue;

    expect(state.context.confirmed).toBe(true);
  }

  expect(
    walk.edges.some((e) => e.event.type === "change" && e.nextState.value === "changing")
  ).toBe(true);
});

test("a read in flight is never shown as the last read's failure: Retry shows Checking", () => {
  for (const snapshot of walk.states) {
    if (snapshot.value === "reading") expect(snapshot.context.readFailure).toBeNull();
  }

  expect(
    walk.edges.some((e) => e.state.context.readFailure !== null && e.event.type === "read")
  ).toBe(true);
});
