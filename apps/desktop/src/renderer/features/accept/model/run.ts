/**
 * The Accept run (01-1) as an XState statechart used as a pure decider: idle, running a step,
 * failed at a step, done. A submit while running, or once done, is ignored; a step or the outcome
 * counts only for the attempt running; a failed run resumes from the progress it kept.
 */
import { createMachine, types } from "xstate";
import type { AcceptEnd } from "./action.ts";
import {
  type AcceptOutcome,
  type AcceptProgress,
  type AcceptRequest,
  type AcceptStep,
  NO_PROGRESS,
  stepsOf,
} from "./flow.ts";

/** What a submit sends, and what the footer says of it while the plan is read again. */
export interface Sent {
  readonly request: AcceptRequest;
  readonly end: AcceptEnd;
  /** The footer's account line when it was sent. */
  readonly account: string;
}

export interface RunContext {
  /** The submit running (or last run); a step or an outcome carries the attempt it belongs to. */
  readonly attempt: number;
  readonly sent: Sent | null;
  /** The step running, or the one that failed; null before the first submit. */
  readonly step: AcceptStep | null;
  readonly progress: AcceptProgress;
  /** Set only in `failed`. */
  readonly message: string | null;
}

export type RunEvent =
  | { readonly type: "submit"; readonly attempt: number; readonly sent: Sent }
  | { readonly type: "step"; readonly attempt: number; readonly step: AcceptStep }
  | { readonly type: "finish"; readonly attempt: number; readonly outcome: AcceptOutcome };

export const RUN_STATES = ["idle", "running", "failed", "done"] as const;

/** The first step `request` still has to take after `progress`. */
const nextStep = (request: AcceptRequest, progress: AcceptProgress): AcceptStep =>
  stepsOf(request).find((step) => !progress.done.includes(step)) ?? "accept";

const submit = ({
  context,
  event,
}: {
  readonly context: RunContext;
  readonly event: { readonly attempt: number; readonly sent: Sent };
}) => ({
  target: "running" as const,
  context: {
    attempt: event.attempt,
    sent: event.sent,
    step: nextStep(event.sent.request, context.progress),
    progress: context.progress,
    message: null,
  },
});

export const acceptRunMachine = createMachine({
  id: "acceptRun",
  schemas: {
    context: types<RunContext>(),
    events: {
      submit: types<{ readonly attempt: number; readonly sent: Sent }>(),
      step: types<{ readonly attempt: number; readonly step: AcceptStep }>(),
      finish: types<{ readonly attempt: number; readonly outcome: AcceptOutcome }>(),
    },
  },
  context: { attempt: 0, sent: null, step: null, progress: NO_PROGRESS, message: null },
  initial: "idle",
  states: {
    idle: { on: { submit } },
    running: {
      on: {
        step: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : { context: { ...context, step: event.step } },
        finish: ({ context, event }) => {
          if (event.attempt !== context.attempt) return undefined;
          const { outcome } = event;

          return outcome.ok
            ? { target: "done", context: { ...context, progress: outcome.progress } }
            : {
                target: "failed",
                context: {
                  ...context,
                  step: outcome.step,
                  progress: outcome.progress,
                  message: outcome.message,
                },
              };
        },
      },
    },
    // Trying again resumes from the progress kept; there is no way back to idle.
    failed: { on: { submit } },
    // Accepted: nothing runs it again.
    done: {},
  },
});

export type RunSnapshot = ReturnType<typeof acceptRunMachine.resolveState>;
