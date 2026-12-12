import { afterEach, describe, expect, test } from "bun:test";
import { walkMachine } from "@polaris/view-state/testing";
import { initialTransition, transition } from "xstate";
import {
  type GateEvent,
  GateView,
  gateViewOf,
  linkGateMachine,
  resetGate,
  stepGate,
} from "./linkGate.ts";

afterEach(resetGate);

const EVENTS: ReadonlyArray<GateEvent> = [
  ...[false, true].flatMap((loaded) =>
    [false, true].map((mustLink) => ({ type: "stores" as const, loaded, mustLink }))
  ),
  { type: "linked" },
  { type: "cancel" },
];

const walk = walkMachine(linkGateMachine, { events: EVENTS });

const homes = (edge: (typeof walk.edges)[number]) =>
  edge.actions.some((action) => "event" in action && action.event.type === "home");

const isStores = (event: GateEvent, loaded: boolean, mustLink: boolean) =>
  event.type === "stores" && event.loaded === loaded && event.mustLink === mustLink;

const viewsAfter = (events: ReadonlyArray<GateEvent>) => {
  let snapshot = initialTransition(linkGateMachine)[0];
  const seen = [gateViewOf(snapshot)._tag];

  for (const event of events) {
    snapshot = transition(linkGateMachine, snapshot, event)[0];
    seen.push(gateViewOf(snapshot)._tag);
  }

  return seen;
};

describe("the Link this iPhone gate (17-1)", () => {
  test("the app shows exactly after both stores are read with somewhere to go, a link, or a way out", () => {
    for (const edge of walk.edges) {
      const { state, event } = edge;
      const entered = edge.nextState.value === "app" && state.value !== "app";

      const leaves =
        (state.value === "loading" && isStores(event, true, false)) ||
        (state.value === "link" && event.type === "linked") ||
        (state.value === "link" && event.type === "cancel" && !state.context.mustLink);

      expect({ from: state.value, event, entered }).toEqual({
        from: state.value,
        event,
        entered: leaves,
      });
    }
  });

  test("the app is reachable", () => {
    expect(walk.states.some((snapshot) => snapshot.value === "app")).toBe(true);
  });

  test("the link screen shows exactly when the stores are read and a link is needed", () => {
    for (const edge of walk.edges) {
      const entered = edge.nextState.value === "link" && edge.state.value !== "link";

      expect(entered).toBe(edge.state.value !== "link" && isStores(edge.event, true, true));
    }
  });

  test("the stack goes back Home exactly when the gate comes back from the app", () => {
    for (const edge of walk.edges)
      expect(homes(edge)).toBe(edge.state.value === "app" && edge.nextState.value === "link");
  });

  test("the link screen offers a way out exactly when there is somewhere else to go", () => {
    for (const snapshot of walk.states) {
      const view = gateViewOf(snapshot);

      if (snapshot.value !== "link") continue;
      expect(view).toEqual(GateView.Link({ cancellable: !snapshot.context.mustLink }));
    }
  });

  test("a cold start of an unlinked phone never shows the app before the gate", () => {
    let snapshot = initialTransition(linkGateMachine)[0];
    const seen = [gateViewOf(snapshot)._tag];

    for (const event of [
      { type: "stores", loaded: false, mustLink: true },
      { type: "stores", loaded: true, mustLink: true },
    ] as const) {
      snapshot = transition(linkGateMachine, snapshot, event)[0];
      seen.push(gateViewOf(snapshot)._tag);
    }

    expect(seen).toEqual(["Loading", "Loading", "Link"]);
  });

  test("a cold start of a linked phone goes from Loading to the app", () => {
    expect(
      viewsAfter([
        { type: "stores", loaded: false, mustLink: false },
        { type: "stores", loaded: true, mustLink: false },
      ])
    ).toEqual(["Loading", "Loading", "App"]);
  });

  test("Linked this iPhone leaves the link screen for the app", () => {
    expect(
      viewsAfter([{ type: "stores", loaded: true, mustLink: true }, { type: "linked" }])
    ).toEqual(["Loading", "Link", "App"]);
  });

  test("an account arriving while the link screen is up keeps it, now with a way out", () => {
    expect(stepGate({ type: "stores", loaded: true, mustLink: true })).toBe(false);
    stepGate({ type: "stores", loaded: true, mustLink: false });
    expect(stepGate({ type: "cancel" })).toBe(false);
    expect(stepGate({ type: "stores", loaded: true, mustLink: true })).toBe(true);
  });
});
