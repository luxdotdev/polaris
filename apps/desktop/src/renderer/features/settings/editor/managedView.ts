/**
 * Tab completion's model well (12-11, ADR 0145): what the status line, meter and buttons may draw
 * from, and two action slots per machine kept outside the well, so a folder save never blocks a
 * download's Cancel and a failure speaks only for the phase it happened in.
 */
import type { ManagedServerStatus } from "@polaris/protocol";
import { createActionStore } from "@polaris/view-state";
import { Data, Option } from "effect";
import { useSyncExternalStore } from "react";

export type Phase = ManagedServerStatus["phase"]["_tag"];

/** An action that failed, and the phase the server was in when it did. */
export interface WellFailure {
  readonly message: string;
  readonly phase: Phase | null;
}

const failureOf = (cause: unknown, phase: Phase | null): WellFailure => ({
  message: cause instanceof Error ? cause.message : String(cause),
  phase,
});

/** Download, Try again, Cancel and Remove. */
export const wellActions = createActionStore<null, WellFailure>({
  defect: (cause) => failureOf(cause, null),
});

/** The folder and the model choice: writes to the machine's preferences. */
export const wellSettings = createActionStore<null, WellFailure>({
  defect: (cause) => failureOf(cause, null),
});

/** Runs `task` in `store`'s slot for the well unless one is out; a failure keeps `phase`. */
export const runInWell = (
  store: typeof wellActions,
  key: string,
  phase: Phase | null,
  task: () => Promise<void>
) =>
  store.run(key, () =>
    task().then(
      () => ({ ok: true as const, value: null }),
      (cause: unknown) => ({ ok: false as const, error: failureOf(cause, phase) })
    )
  );

export const useWellSlot = (store: typeof wellActions, key: string) =>
  useSyncExternalStore(store.subscribe, () => store.get(key));

type Slot = ReturnType<typeof wellActions.get>;

/** The failure on show: an action's, else a setting write's; none while either is retried. */
export const lastFailure = (acting: Slot, saving: Slot): WellFailure | null =>
  Option.getOrNull(acting.value === "failed" ? acting.context.error : Option.none()) ??
  Option.getOrNull(saving.value === "failed" ? saving.context.error : Option.none());

/** The failure the view lets through. */
export const shownFailure = (view: WellView) =>
  WellView.$match(view, {
    Offline: () => null,
    Checking: ({ failure }) => Option.getOrNull(failure),
    Live: ({ failure }) => Option.getOrNull(failure),
  });

/** Tests share the stores. */
export const resetModelWell = () => {
  wellActions.clear();
  wellSettings.clear();
};

export interface WellInput {
  readonly connected: boolean;
  /** The watched phase, else the last inspection's; null before either. */
  readonly phase: Phase | null;
  readonly acting: boolean;
  readonly saving: boolean;
  /** The last failed action or setting write, until the next one starts. */
  readonly failure: WellFailure | null;
  /** This machine's own preferences arrived, so a write keeps the rest of them. */
  readonly preferencesLoaded: boolean;
}

export type WellView = Data.TaggedEnum<{
  /** The machine is away: a kept phase draws nothing. */
  Offline: Record<never, never>;
  Checking: { readonly failure: Option.Option<string> };
  Live: {
    readonly phase: Phase;
    /** The phase's own buttons can be pressed: no other action is out. */
    readonly canAct: boolean;
    readonly failure: Option.Option<string>;
  };
}>;

export const WellView = Data.taggedEnum<WellView>();

// A failure from another phase is about a server that has since moved on.
const failureIn = ({ failure, phase }: WellInput) =>
  failure !== null && failure.phase === phase ? Option.some(failure.message) : Option.none();

export const wellViewOf = (input: WellInput): WellView => {
  if (!input.connected) return WellView.Offline();

  if (input.phase === null) return WellView.Checking({ failure: failureIn(input) });

  return WellView.Live({ phase: input.phase, canAct: !input.acting, failure: failureIn(input) });
};

/** The folder and model can be changed: live, loaded and no setting write out. */
export const canConfigure = (input: WellInput) =>
  input.connected && input.preferencesLoaded && !input.saving;
