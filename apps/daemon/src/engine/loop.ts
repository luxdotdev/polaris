/**
 * The Loop lifecycle (ADR 0122). A Loop's status is always this machine's state reached by
 * folding its events; nothing here holds state of its own.
 */
import type { LoopStatus } from "@polaris/protocol";
import { createMachine, isUnhandled, transition, types } from "xstate";

const none = types<Record<string, never>>();

export const loopMachine = createMachine({
  id: "loop",
  schemas: {
    events: {
      /** The exit condition held after a Round. */
      Exit: none,
      /** It did not hold and the cap allows another Round. */
      NextRound: none,
      /** It did not hold and the Round was the cap. */
      Cap: none,
      /** The Daemon could not run the check. */
      Uncheck: none,
      RaiseCap: none,
      /** The exit condition became stricter; the status stays. */
      Tighten: none,
      Recheck: none,
      End: none,
      HandUp: none,
    },
  },
  initial: "running",
  states: {
    running: {
      on: {
        Exit: () => ({ target: "exited" }),
        NextRound: () => ({}),
        Cap: () => ({ target: "capped" }),
        Uncheck: () => ({ target: "unchecked" }),
        RaiseCap: () => ({}),
        Tighten: () => ({}),
        End: () => ({ target: "ended" }),
      },
    },
    capped: {
      on: {
        RaiseCap: () => ({ target: "running" }),
        Tighten: () => ({}),
        End: () => ({ target: "ended" }),
        HandUp: () => ({}),
      },
    },
    unchecked: {
      on: {
        Recheck: () => ({ target: "running" }),
        RaiseCap: () => ({}),
        Tighten: () => ({}),
        End: () => ({ target: "ended" }),
        HandUp: () => ({}),
      },
    },
    exited: {},
    ended: {},
  },
});

export type LoopInput = Parameters<typeof loopMachine.transition>[1];

/** The status `input` leads to from `status`, or null when the Loop does not take it there. */
export const loopTransition = (status: LoopStatus, input: LoopInput): LoopStatus | null => {
  const snapshot = loopMachine.resolveState({ value: status });
  const result = transition(loopMachine, snapshot, input);

  if (isUnhandled(snapshot, result)) return null;

  return result[0].value;
};
