/**
 * One Commit box's commit run as an XState pure decider (04-8): idle → running → idle (it landed)
 * or failed. A feed that ends with no answer fails the run, and a run that failed gives way once
 * git has nothing left to commit. Each event names its attempt; one from an older feed is ignored.
 */
import { createMachine, type SnapshotFrom, types } from "xstate";

/** Hooks can print a lot; the box keeps the end, where the reason usually is. */
export const KEPT_OUTPUT = 64 * 1024;

/** The copy for a commit feed that closed without saying how the commit went. */
export const NO_ANSWER = "The Host closed the commit without saying whether it landed.";

interface RunContext {
  /** The commit this run is (or last was); a feed's events carry the attempt they belong to. */
  readonly attempt: number;
  readonly startedAt: number;
  readonly output: string;
  readonly exitCode: number | null;
}

export type RunEvent =
  | { readonly type: "start"; readonly attempt: number; readonly at: number }
  | { readonly type: "output"; readonly attempt: number; readonly text: string }
  | { readonly type: "committed"; readonly attempt: number }
  | { readonly type: "failed"; readonly attempt: number; readonly exitCode: number | null }
  | { readonly type: "ended"; readonly attempt: number; readonly error: string | null }
  | { readonly type: "clean" };

const appended = (output: string, text: string) => (output + text).slice(-KEPT_OUTPUT);

const IDLE: RunContext = { attempt: 0, startedAt: 0, output: "", exitCode: null };

const started = (event: { readonly attempt: number; readonly at: number }) => ({
  target: "running" as const,
  context: { attempt: event.attempt, startedAt: event.at, output: "", exitCode: null },
});

export const commitRunMachine = createMachine({
  id: "commitRun",
  schemas: {
    context: types<RunContext>(),
    events: {
      start: types<{ readonly attempt: number; readonly at: number }>(),
      output: types<{ readonly attempt: number; readonly text: string }>(),
      committed: types<{ readonly attempt: number }>(),
      failed: types<{ readonly attempt: number; readonly exitCode: number | null }>(),
      ended: types<{ readonly attempt: number; readonly error: string | null }>(),
      clean: types<Record<string, never>>(),
    },
  },
  context: IDLE,
  initial: "idle",
  states: {
    idle: {
      on: { start: ({ event }) => started(event) },
    },
    running: {
      on: {
        output: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : { context: { ...context, output: appended(context.output, event.text) } },
        committed: ({ context, event }) =>
          event.attempt !== context.attempt ? undefined : { target: "idle", context: IDLE },
        failed: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : { target: "failed", context: { ...context, exitCode: event.exitCode } },
        ended: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : {
                target: "failed",
                context: {
                  ...context,
                  exitCode: null,
                  output: appended(context.output, event.error ?? NO_ANSWER),
                },
              },
      },
    },
    failed: {
      on: {
        start: ({ event }) => started(event),
        clean: () => ({ target: "idle", context: IDLE }),
      },
    },
  },
});

export type CommitRunSnapshot = SnapshotFrom<typeof commitRunMachine>;
