/**
 * Restart daemon's lifecycle for one Host as an XState v6 pure decider (ADR 0145, 07-1):
 * idle → previewing → confirm | restarting → back | failed.
 *
 * Snapshots live outside HostPage in `createMachineStore`, keyed by `hostKey`, so leaving and
 * returning while restarting never drops the in-flight restart, and a second press or header-menu
 * click is ignored while busy. Leaving while previewing or confirming goes back to idle.
 */
import { createMachineStore } from "@polaris/view-state";
import { Match } from "effect";
import { createMachine, types } from "xstate";
import type { RestartDaemonResult, RestartPreviewView } from "../../../../shared/restart.ts";
import type { Failed } from "./model.ts";

export type Back = Extract<RestartDaemonResult, { readonly outcome: "back" }>;

export const RESTART_STEPS = [
  "idle",
  "previewing",
  "confirm",
  "restarting",
  "back",
  "failed",
] as const;

export type RestartStep = (typeof RESTART_STEPS)[number];

export interface RestartContext {
  readonly attempt: number;
  readonly preview: RestartPreviewView | null;
  readonly stoppedAt: number | null;
  readonly turns: number | null;
  readonly back: Back | null;
  readonly backAt: number | null;
  readonly failed: Failed | null;
}

export type RestartEvent =
  | { readonly type: "begin"; readonly attempt: number }
  | {
      readonly type: "previewConfirm";
      readonly attempt: number;
      readonly preview: RestartPreviewView;
    }
  | {
      readonly type: "previewRun";
      readonly attempt: number;
      readonly stoppedAt: number;
      readonly turns: number | null;
    }
  | { readonly type: "previewCancel"; readonly attempt: number }
  | {
      readonly type: "confirm";
      readonly attempt: number;
      readonly stoppedAt: number;
      readonly turns: number | null;
    }
  | { readonly type: "cancel" }
  | { readonly type: "back"; readonly attempt: number; readonly result: Back; readonly at: number }
  | { readonly type: "fail"; readonly attempt: number; readonly result: Failed }
  | { readonly type: "abort"; readonly attempt: number }
  | { readonly type: "dismiss" }
  | { readonly type: "dismissBack" }
  | { readonly type: "leave" };

const cleared = (attempt: number): RestartContext => ({
  attempt,
  preview: null,
  stoppedAt: null,
  turns: null,
  back: null,
  backAt: null,
  failed: null,
});

const begin = ({ event }: { readonly event: { readonly attempt: number } }) => ({
  target: "previewing" as const,
  context: cleared(event.attempt),
});

const toIdle = ({ context }: { readonly context: RestartContext }) => ({
  target: "idle" as const,
  context: cleared(context.attempt),
});

export const restartMachine = createMachine({
  id: "restartDaemon",
  schemas: {
    context: types<RestartContext>(),
    events: {
      begin: types<{ readonly attempt: number }>(),
      previewConfirm: types<{
        readonly attempt: number;
        readonly preview: RestartPreviewView;
      }>(),
      previewRun: types<{
        readonly attempt: number;
        readonly stoppedAt: number;
        readonly turns: number | null;
      }>(),
      previewCancel: types<{ readonly attempt: number }>(),
      confirm: types<{
        readonly attempt: number;
        readonly stoppedAt: number;
        readonly turns: number | null;
      }>(),
      cancel: types<Record<string, never>>(),
      back: types<{ readonly attempt: number; readonly result: Back; readonly at: number }>(),
      fail: types<{ readonly attempt: number; readonly result: Failed }>(),
      abort: types<{ readonly attempt: number }>(),
      dismiss: types<Record<string, never>>(),
      dismissBack: types<Record<string, never>>(),
      leave: types<Record<string, never>>(),
    },
  },
  context: cleared(0),
  initial: "idle",
  states: {
    idle: { on: { begin } },
    previewing: {
      on: {
        previewConfirm: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : {
                target: "confirm",
                context: { ...cleared(context.attempt), preview: event.preview },
              },
        previewRun: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : {
                target: "restarting",
                context: {
                  ...cleared(context.attempt),
                  stoppedAt: event.stoppedAt,
                  turns: event.turns,
                },
              },
        previewCancel: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : { target: "idle", context: cleared(context.attempt) },
        // A preview reply after this carries an attempt idle doesn't wait on, so it's dropped.
        leave: toIdle,
      },
    },
    confirm: {
      on: {
        confirm: ({ event }) => ({
          target: "restarting",
          context: {
            ...cleared(event.attempt),
            stoppedAt: event.stoppedAt,
            turns: event.turns,
          },
        }),
        cancel: toIdle,
        leave: toIdle,
      },
    },
    restarting: {
      on: {
        back: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : {
                target: "back",
                context: { ...cleared(context.attempt), back: event.result, backAt: event.at },
              },
        fail: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : {
                target: "failed",
                context: { ...cleared(context.attempt), failed: event.result },
              },
        abort: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : { target: "idle", context: cleared(context.attempt) },
      },
    },
    back: { on: { begin, dismiss: toIdle, dismissBack: toIdle, leave: toIdle } },
    failed: { on: { begin, dismiss: toIdle } },
  },
});

export type RestartSnapshot = ReturnType<typeof restartMachine.resolveState>;

export type RestartState =
  | { readonly step: "idle" }
  | { readonly step: "previewing" }
  | { readonly step: "confirm"; readonly preview: RestartPreviewView }
  | { readonly step: "restarting"; readonly stoppedAt: number; readonly turns: number | null }
  | { readonly step: "back"; readonly result: Back; readonly at: number }
  | { readonly step: "failed"; readonly result: Failed };

const IDLE: RestartState = { step: "idle" };

const PREVIEWING: RestartState = { step: "previewing" };

/** Projects a machine snapshot into the discriminated `RestartState` the UI renders. */
export const restartStateOf = (snapshot: RestartSnapshot): RestartState => {
  const { context } = snapshot;

  return Match.value(snapshot.value).pipe(
    Match.when("previewing", () => PREVIEWING),
    Match.when("confirm", () =>
      context.preview === null ? IDLE : { step: "confirm" as const, preview: context.preview }
    ),
    Match.when("restarting", () =>
      context.stoppedAt === null
        ? IDLE
        : { step: "restarting" as const, stoppedAt: context.stoppedAt, turns: context.turns }
    ),
    Match.when("back", () =>
      context.back === null || context.backAt === null
        ? IDLE
        : { step: "back" as const, result: context.back, at: context.backAt }
    ),
    Match.when("failed", () =>
      context.failed === null ? IDLE : { step: "failed" as const, result: context.failed }
    ),
    Match.orElse(() => IDLE)
  );
};

/** Whether a restart is in progress (preview, confirm, or restarting) and must block re-entry. */
export const isRestartBusy = (state: RestartState): boolean =>
  state.step === "previewing" || state.step === "confirm" || state.step === "restarting";

export const restartStore = createMachineStore(restartMachine);
