import { describe, expect, test } from "bun:test";
import { createMachine, types } from "xstate";
import { walkMachine } from "./graph.testing.ts";

// A counter that emits an effect on each step, with unbounded context.
const counter = createMachine({
  schemas: {
    context: types<{ readonly n: number }>(),
    events: { add: types<Record<string, never>>() },
    emitted: { added: types<{ readonly n: number }>() },
  },
  context: { n: 0 },
  initial: "counting",
  states: {
    counting: {
      on: {
        add: ({ context }, enq) => {
          enq.emit({ type: "added", n: context.n + 1 });

          return { context: { n: context.n + 1 } };
        },
      },
    },
  },
});

const ADD = [{ type: "add" }] as const;

describe("walkMachine", () => {
  test("each edge carries the effects its step emitted", () => {
    const walk = walkMachine(counter, {
      events: ADD,
      eventsIn: (s) => (s.context.n >= 2 ? [] : ADD),
    });

    expect(walk.edges.map((e) => [e.state.context.n, e.actions.length])).toEqual([
      [0, 1],
      [1, 1],
    ]);
  });

  test("events per state bound an unbounded context", () => {
    const walk = walkMachine(counter, {
      events: ADD,
      eventsIn: (s) => (s.context.n >= 3 ? [] : ADD),
    });

    expect(walk.states.map((s) => s.context.n)).toEqual([0, 1, 2, 3]);
  });

  test("a limit stops a walk that would never end, loudly", () => {
    expect(() => walkMachine(counter, { events: ADD, limit: 50 })).toThrow("limit");
  });
});
