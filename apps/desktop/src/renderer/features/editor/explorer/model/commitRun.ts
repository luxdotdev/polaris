/**
 * One Commit box's commit run as an XState pure decider (04-8): idle → running → idle (it landed)
 * or failed. A feed that ends with no answer fails the run, and a run that failed gives way once
 * git has nothing left to commit.
 */
import { createMachine, type SnapshotFrom, types } from "xstate";

/** Hooks can print a lot; the box keeps the end, where the reason usually is. */
export const KEPT_OUTPUT = 64 * 1024;

/** The copy for a commit feed that closed without saying how the commit went. */
export const NO_ANSWER = "The Host closed the commit without saying whether it landed.";

interface RunContext {
  readonly startedAt: number;
  readonly output: string;
  readonly exitCode: number | null;
}

export type RunEvent =
  | { readonly type: "start"; readonly at: number }
  | { readonly type: "output"; readonly text: string }
  | { readonly type: "committed" }
  | { readonly type: "failed"; readonly exitCode: number | null }
  | { readonly type: "ended"; readonly error: string | null }
  | { readonly type: "clean" };

const appended = (output: string, text: string) => (output + text).slice(-KEPT_OUTPUT);

const IDLE: RunContext = { startedAt: 0, output: "", exitCode: null };

export const commitRunMachine = createMachine({
  id: "commitRun",
  schemas: {
    context: types<RunContext>(),
    events: {
      start: types<{ readonly at: number }>(),
      output: types<{ readonly text: string }>(),
      committed: types<Record<string, never>>(),
      failed: types<{ readonly exitCode: number | null }>(),
      ended: types<{ readonly error: string | null }>(),
      clean: types<Record<string, never>>(),
    },
  },
  context: IDLE,
  initial: "idle",
  states: {
    idle: {
      on: {
        start: ({ event }) => ({
          target: "running",
          context: { startedAt: event.at, output: "", exitCode: null },
        }),
      },
    },
    running: {
      on: {
        output: ({ context, event }) => ({
          context: { ...context, output: appended(context.output, event.text) },
        }),
        committed: () => ({ target: "idle", context: IDLE }),
        failed: ({ context, event }) => ({
          target: "failed",
          context: { ...context, exitCode: event.exitCode },
        }),
        ended: ({ context, event }) => ({
          target: "failed",
          context: {
            ...context,
            exitCode: null,
            output: appended(context.output, event.error ?? NO_ANSWER),
          },
        }),
      },
    },
    failed: {
      on: {
        start: ({ event }) => ({
          target: "running",
          context: { startedAt: event.at, output: "", exitCode: null },
        }),
        clean: () => ({ target: "idle", context: IDLE }),
      },
    },
  },
});

export type CommitRunSnapshot = SnapshotFrom<typeof commitRunMachine>;
