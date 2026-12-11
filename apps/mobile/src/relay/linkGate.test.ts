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

const moves = walk.edges.filter((edge) => edge.nextState.value !== edge.state.value);

const homes = (edge: (typeof walk.edges)[number]) =>
  edge.actions.some((action) => "event" in action && action.event.type === "home");

const isStores = (event: GateEvent, loaded: boolean, mustLink: boolean) =>
  event.type === "stores" && event.loaded === loaded && event.mustLink === mustLink;

describe("the Link this iPhone gate (17-1)", () => {
  test("the app shows only after both stores are read, and never with nowhere to go", () => {
    for (const edge of moves.filter((e) => e.nextState.value === "app")) {
      const { state, event } = edge;

      const left =
        (state.value === "loading" && isStores(event, true, false)) ||
        (state.value === "link" && event.type === "linked") ||
        (state.value === "link" && event.type === "cancel" && !state.context.mustLink);

      expect({ from: state.value, event, left }).toMatchObject({ left: true });
    }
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

  test("an account arriving while the link screen is up keeps it, now with a way out", () => {
    expect(stepGate({ type: "stores", loaded: true, mustLink: true })).toBe(false);
    stepGate({ type: "stores", loaded: true, mustLink: false });
    expect(stepGate({ type: "cancel" })).toBe(false);
    expect(stepGate({ type: "stores", loaded: true, mustLink: true })).toBe(true);
  });
});
