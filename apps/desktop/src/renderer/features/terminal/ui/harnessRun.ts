/**
 * An inline sign-in terminal's run (14-12) as a pure decider: waiting for the Host, opening,
 * live, exited, failed to open, or cut off by the Host going away. Only the current run's
 * terminal counts, and Run again drops the old one before the new one opens.
 */
import { createMachineStore, type MachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, type EventFromLogic, types } from "xstate";
import type { TerminalId } from "@polaris/protocol";
import { endedLine } from "../model/launch.ts";
import type { TabStatus } from "../model/tabs.ts";

interface Context {
  /** The run being opened or shown; 0 before the first. */
  readonly run: number;
  /** The run's terminal, while it is live or its output is kept after the exit. */
  readonly terminalId: TerminalId | null;
  /** How the run ended, in words, beside Run again. */
  readonly ended: string | null;
}

const START: Context = { run: 0, terminalId: null, ended: null };

const next = ({ context }: { readonly context: Context }) => ({
  target: "opening" as const,
  context: { run: context.run + 1, terminalId: null, ended: null },
});

const away = ({ context }: { readonly context: Context }) => ({
  target: "waiting" as const,
  context: { ...context, terminalId: null, ended: null },
});

export const harnessRunMachine = createMachine({
  id: "harnessRun",
  schemas: {
    context: types<Context>(),
    events: {
      /** The Host is connected with its home known. */
      home: types<Record<string, never>>(),
      /** The Host went away: its terminal is closed. */
      away: types<Record<string, never>>(),
      opened: types<{ readonly run: number; readonly terminalId: TerminalId }>(),
      openFailed: types<{ readonly run: number; readonly message: string }>(),
      status: types<{ readonly terminalId: string; readonly status: TabStatus }>(),
      runAgain: types<Record<string, never>>(),
    },
    emitted: {
      /** The command ended; the page probes the Host again. */
      exited: types<{ readonly code: number | null }>(),
    },
  },
  context: START,
  initial: "waiting",
  states: {
    // A run cut off by the Host going away waits for a click, never runs again by itself.
    waiting: {
      on: {
        home: ({ context }) =>
          context.run === 0
            ? next({ context })
            : { target: "lost" as const, context: { ...context, terminalId: null } },
      },
    },
    opening: {
      on: {
        opened: ({ context, event }) =>
          event.run === context.run
            ? { target: "live", context: { ...context, terminalId: event.terminalId } }
            : undefined,
        openFailed: ({ context, event }) =>
          event.run === context.run
            ? {
                target: "failed",
                context: {
                  ...context,
                  ended: endedLine({ kind: "failed", message: event.message }),
                },
              }
            : undefined,
        away,
      },
    },
    live: {
      on: {
        status: ({ context, event }, enq) => {
          if (event.terminalId !== context.terminalId) return undefined;
          const { status } = event;

          if (status.kind === "exited") {
            enq.emit({ type: "exited", code: status.code });

            return { target: "exited", context: { ...context, ended: endedLine(status) } };
          }

          return status.kind === "failed"
            ? {
                target: "failed",
                context: { ...context, terminalId: null, ended: endedLine(status) },
              }
            : undefined;
        },
        away,
      },
    },
    exited: { on: { runAgain: next, away } },
    failed: { on: { runAgain: next, away } },
    lost: { on: { runAgain: next, away } },
  },
});

export type HarnessRunSnapshot = ReturnType<typeof harnessRunMachine.resolveState>;

export type HarnessRunPhase = HarnessRunSnapshot["value"];

export type HarnessRunEvent = EventFromLogic<typeof harnessRunMachine>;

interface Exited {
  readonly type: "exited";
  readonly code: number | null;
}

const runs: MachineStore<HarnessRunSnapshot, HarnessRunEvent, Exited> =
  createMachineStore(harnessRunMachine);

export const harnessRun = (key: string): HarnessRunSnapshot => runs.get(key);

export const useHarnessRun = (key: string): HarnessRunSnapshot =>
  useSyncExternalStore(runs.subscribe, () => runs.get(key));

export interface HarnessRunStep {
  readonly handled: boolean;
  /** The exit code when this step was the command exiting; undefined otherwise. */
  readonly exited: number | null | undefined;
}

export const stepHarnessRun = (key: string, event: HarnessRunEvent): HarnessRunStep => {
  const { handled, emitted } = runs.step(key, event);
  const exit = emitted.find((e) => e.type === "exited");

  return { handled, exited: exit === undefined ? undefined : exit.code };
};

/** The terminal unmounted: its run goes. */
export const forgetHarnessRun = (key: string) => runs.forget(key);

/** A test's teardown. */
export const clearHarnessRuns = () => runs.clear();
