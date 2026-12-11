import { describe, expect, test } from "bun:test";
import { Match, Option } from "effect";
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

  test("each state renders one thing: the last answer under Sending…, the right one when settled", () => {
    const shown = renderEach(walk, (s) => {
      const last = Option.getOrElse(s.context.value, () => "Send");

      return Match.value(s.value).pipe(
        Match.when("pending", () => `Sending… over ${last}`),
        Match.when("failed", () => `${Option.getOrThrow(s.context.error)} over ${last}`),
        Match.orElse(() => last)
      );
    });

    for (const { snapshot, rendered } of shown) {
      if (snapshot.value === "done") expect(rendered).toStartWith("sent");

      if (snapshot.value === "failed") expect(rendered).toStartWith("refused");

      if (snapshot.value === "idle") expect(rendered).toBe("Send");
    }
  });

  test("no error shows while pending or done", () => {
    for (const state of walk.states.filter((s) => s.value === "pending" || s.value === "done"))
      expect(state.context.error).toEqual(Option.none());
  });

  test("a resubmit keeps the last answer through pending and a failure; reset clears it", () => {
    for (const { state, event, nextState } of walk.edges) {
      const kept =
        event.type === "submit" || (event.type === "fail" && nextState.value === "failed");

      const cleared = event.type === "reset" && nextState.value === "idle";

      if (kept) expect(nextState.context.value).toEqual(state.context.value);

      if (cleared) expect(nextState.context.value).toEqual(Option.none());
    }

    expect(walk.states.some((s) => s.value === "pending" && Option.isSome(s.context.value))).toBe(
      true
    );
  });
});
