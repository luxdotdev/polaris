/**
 * Starting a Sweep from the form (15-9, ADR 0145): one start per Workspace in a keyed action store
 * outside the form, so closing the popover or rekeying the form never loses a start in flight,
 * and the pure view of the form's primary and status line.
 */
import type { SessionId } from "@polaris/protocol";
import { type ActionState, createActionStore, type Outcome } from "@polaris/view-state";
import { Data } from "effect";
import { useSyncExternalStore } from "react";
import type { VulnerabilitiesAt } from "./feed.ts";

/** A start answers the session it started; a refusal is toasted by `send`, so it carries nothing. */
const starts = createActionStore<SessionId, null>({ defect: () => null });

const keyOf = (at: VulnerabilitiesAt) => `${at.hostKey}\u0000${at.workspaceId}`;

export const useSweepStart = (at: VulnerabilitiesAt): ActionState => {
  const key = keyOf(at);

  return useSyncExternalStore(starts.subscribe, () => starts.get(key).value);
};

/** Starts once per Workspace: a second start while one is out never runs its task. */
export const runSweepStart = (
  at: VulnerabilitiesAt,
  task: () => Promise<Outcome<SessionId, null>>
) => starts.run(keyOf(at), task);

/** The user changed what to sweep or the runner: a started or failed start is behind them. */
export const resetSweepStart = (at: VulnerabilitiesAt) => starts.reset(keyOf(at));

/** The popover closed: a settled start is done with; one still out keeps its reply. */
export const forgetSettledSweepStart = (at: VulnerabilitiesAt) => {
  const key = keyOf(at);

  starts.forgetSettled((k) => k === key);
};

/** Tests share the store. */
export const resetSweepStarts = () => starts.clear();

export type SweepPrimary = Data.TaggedEnum<{
  /** Availability hasn't answered and no session gives a runner: nothing to start yet. */
  Checking: Record<never, never>;
  /** No Harness can run a Sweep: the button opens a new session instead. */
  NewSession: { readonly disabled: boolean };
  Start: { readonly disabled: boolean };
  Starting: Record<never, never>;
  Started: Record<never, never>;
}>;

export const SweepPrimary = Data.taggedEnum<SweepPrimary>();

export type SweepStatus = Data.TaggedEnum<{
  None: Record<never, never>;
  Started: Record<never, never>;
  Failed: Record<never, never>;
}>;

export const SweepStatus = Data.taggedEnum<SweepStatus>();

export interface StartSweepInput {
  readonly start: ActionState;
  readonly hasRunner: boolean;
  /** The Host hasn't reported its Harnesses yet. */
  readonly checking: boolean;
  /** The Host is away. */
  readonly away: boolean;
}

const readyPrimary = ({ hasRunner, checking, away }: StartSweepInput): SweepPrimary => {
  if (hasRunner) return SweepPrimary.Start({ disabled: away });

  return checking ? SweepPrimary.Checking() : SweepPrimary.NewSession({ disabled: away });
};

export interface StartSweepView {
  readonly primary: SweepPrimary;
  readonly status: SweepStatus;
}

export const startSweepViewOf = (input: StartSweepInput): StartSweepView => {
  switch (input.start) {
    case "pending":
      return { primary: SweepPrimary.Starting(), status: SweepStatus.None() };
    case "done":
      return { primary: SweepPrimary.Started(), status: SweepStatus.Started() };
    case "failed":
      return { primary: readyPrimary(input), status: SweepStatus.Failed() };
    case "idle":
      return { primary: readyPrimary(input), status: SweepStatus.None() };
  }
};
