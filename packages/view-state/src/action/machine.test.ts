import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { isUnhandled, transition } from "xstate";
import { renderEach, walkMachine } from "../graph.testing.ts";
import { ACTION_STATES, type ActionEvent, actionMachine, type ActionSnapshot } from "./machine.ts";

type Event = ActionEvent<string, string>;

type Snapshot = ActionSnapshot<string, string>;

const machine = actionMachine<string, string>();

/** Two attempts, and each reply for either, so stale replies are tried in every state. */
const EVENTS: ReadonlyArray<Event> = [
  { type: "submit", attempt: 1 },
  { type: "submit", attempt: 2 },
  ...[1, 2].flatMap((attempt): ReadonlyArray<Event> => [
    { type: "succeed", attempt, value: `sent ${attempt}` },
    { type: "fail", attempt, error: `refused ${attempt}` },
  ]),
  { type: "reset" },
];

const walk = walkMachine(machine, { events: EVENTS });

const handled = (state: Snapshot, event: Event) =>
  !isUnhandled(state, transition(machine, state, event));

describe("the action machine, over every reachable state", () => {
  test("it reaches idle, pending, done and failed", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(new Set(ACTION_STATES));
  });

  test("a second submit while pending is ignored", () => {
    for (const state of walk.states.filter((s) => s.value === "pending"))
      expect(handled(state, { type: "submit", attempt: 9 })).toBe(false);
  });

  test("a reply counts only while pending, and only for the attempt pending", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "succeed" && event.type !== "fail") continue;
      const answers = state.value === "pending" && state.context.attempt === event.attempt;

      expect([handled(state, event), nextState.value]).toEqual(
        answers ? [true, event.type === "succeed" ? "done" : "failed"] : [false, state.value]
      );
    }
  });

  test("reset never leaves pending", () => {
    for (const state of walk.states.filter((s) => s.value === "pending"))
      expect(handled(state, { type: "reset" })).toBe(false);
  });

  test("each state renders one thing: no answer while pending, the right one when settled", () => {
    const shown = renderEach(walk, (s) =>
      s.value === "pending"
        ? "Sending…"
        : Option.getOrElse(s.context.value, () => Option.getOrElse(s.context.error, () => "Send"))
    );

    for (const { snapshot, rendered } of shown) {
      if (snapshot.value === "done") expect(rendered).toStartWith("sent");

      if (snapshot.value === "failed") expect(rendered).toStartWith("refused");

      if (snapshot.value === "idle") expect(rendered).toBe("Send");
    }
  });
});
