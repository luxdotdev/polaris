/**
 * What a refactor controller is doing (05-6), as an XState statechart used as a pure decider:
 * idle, preparing a preview, running an action, or restoring recovery. One thing at a time, a
 * restore yields to anything the user starts, and only the current try's answer settles it.
 */
import { createMachine, type EventFromLogic, isUnhandled, transition, types } from "xstate";

interface Context {
  /** The current try; its answer carries the try it answers. */
  readonly attempt: number;
}

type Try = { readonly event: { readonly attempt: number } };

const start =
  <T extends "previewing" | "working" | "restoring">(target: T) =>
  ({ event }: Try) => ({ target, context: { attempt: event.attempt } });

const settle = ({ context, event }: Try & { readonly context: Context }) =>
  event.attempt === context.attempt ? { target: "idle" as const } : undefined;

export const refactorPhaseMachine = createMachine({
  id: "refactorPhase",
  schemas: {
    context: types<Context>(),
    events: {
      /** Preparing a preview: a server's proposal, or a code action before it runs. */
      offer: types<{ readonly attempt: number }>(),
      /** Accept, Check again or Undo. */
      act: types<{ readonly attempt: number }>(),
      /** Loading a group that still needs the user, at start. */
      restore: types<{ readonly attempt: number }>(),
      settle: types<{ readonly attempt: number }>(),
    },
  },
  context: { attempt: 0 },
  initial: "idle",
  states: {
    idle: {
      on: { offer: start("previewing"), act: start("working"), restore: start("restoring") },
    },
    // A restore yields: what the user starts wins, and the restore's answer no longer settles.
    restoring: {
      on: {
        offer: start("previewing"),
        act: start("working"),
        restore: start("restoring"),
        settle,
      },
    },
    previewing: { on: { settle } },
    working: { on: { settle } },
  },
});

export type RefactorPhase = ReturnType<typeof refactorPhaseMachine.resolveState>;

export type PhaseEvent = EventFromLogic<typeof refactorPhaseMachine>;

export const IDLE: RefactorPhase = refactorPhaseMachine.resolveState({
  value: "idle",
  context: { attempt: 0 },
});

/** The next phase, or null when the machine refuses the event. */
export const stepPhase = (phase: RefactorPhase, event: PhaseEvent): RefactorPhase | null => {
  const result = transition(refactorPhaseMachine, phase, event);

  return isUnhandled(phase, result) ? null : result[0];
};

/** Preparing a preview or running an action: the user can't start another. */
export const isBusy = (phase: RefactorPhase) =>
  phase.value === "previewing" || phase.value === "working";
