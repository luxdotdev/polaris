/**
 * A Table tab's commit (03-4) as an XState statechart used as a pure decider: idle, confirming a
 * remote bulk commit, committing, then failed or committed. Only one commit is on its way per tab,
 * and only the answer to that one counts.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { IpcError } from "../../../../../../shared/api.ts";
import type { StagedCount } from "./staged.ts";

export type CommitState =
  | { readonly status: "idle" }
  | { readonly status: "confirming" }
  | { readonly status: "committing" }
  | { readonly status: "failed"; readonly error: IpcError }
  | { readonly status: "committed"; readonly count: StagedCount };

interface Context {
  /** The commit on its way; an answer carries the attempt it answers. */
  readonly attempt: number;
  readonly error: IpcError | null;
  readonly count: StagedCount | null;
}

const NONE = { error: null, count: null };

type Attempted = { readonly event: { readonly attempt: number } };

const send = ({ event }: Attempted) => ({
  target: "committing" as const,
  context: { attempt: event.attempt, ...NONE },
});

const request = ({
  event,
}: {
  readonly event: { readonly attempt: number; readonly confirm: boolean };
}) =>
  event.confirm
    ? { target: "confirming" as const, context: { attempt: 0, ...NONE } }
    : send({ event });

const idle = { target: "idle" as const, context: { attempt: 0, ...NONE } };

/** An answer to the commit on its way; any other is dropped. */
const answer =
  <E extends { readonly attempt: number }>(
    next: (event: E) => {
      readonly target: "idle" | "failed" | "committed";
      readonly context: Context;
    }
  ) =>
  ({ context, event }: { readonly context: Context; readonly event: E }) =>
    event.attempt === context.attempt ? next(event) : undefined;

export const commitMachine = createMachine({
  id: "commit",
  schemas: {
    context: types<Context>(),
    events: {
      /** ⌘S or the footer's Commit: `confirm` for a remote bulk commit. */
      request: types<{ readonly attempt: number; readonly confirm: boolean }>(),
      /** "Commit to …" on the remote confirm. */
      confirm: types<{ readonly attempt: number }>(),
      /** Cancel on the confirm, or its source no longer takes the commit. */
      cancel: types<Record<string, never>>(),
      landed: types<{ readonly attempt: number; readonly count: StagedCount }>(),
      failed: types<{ readonly attempt: number; readonly error: IpcError }>(),
      /** The database refused named cells; they are marked and nothing was written. */
      conflicted: types<{ readonly attempt: number }>(),
      /** A new edit, undo, discard or a conflict's answer: the last commit's word goes. */
      edited: types<Record<string, never>>(),
    },
  },
  context: { attempt: 0, ...NONE },
  initial: "idle",
  states: {
    idle: { on: { request } },
    confirming: { on: { confirm: send, cancel: idle } },
    committing: {
      on: {
        landed: answer((e: { readonly attempt: number; readonly count: StagedCount }) => ({
          target: "committed",
          context: { attempt: 0, error: null, count: e.count },
        })),
        failed: answer((e: { readonly attempt: number; readonly error: IpcError }) => ({
          target: "failed",
          context: { attempt: 0, error: e.error, count: null },
        })),
        conflicted: answer(() => idle),
      },
    },
    failed: { on: { request, edited: idle } },
    committed: { on: { request, edited: idle } },
  },
});

export type CommitSnapshot = ReturnType<typeof commitMachine.resolveState>;

/** The snapshot as the views read it. */
export const commitStateOf = ({ value, context }: CommitSnapshot): CommitState => {
  if (value === "failed" && context.error !== null)
    return { status: "failed", error: context.error };

  if (value === "committed" && context.count !== null)
    return { status: "committed", count: context.count };

  return { status: value === "confirming" || value === "committing" ? value : "idle" };
};

const commits = createMachineStore(commitMachine);

let attempts = 0;

export const nextAttempt = () => ++attempts;

export const commitOf = (key: string) => commits.get(key);

export const useCommitSnapshot = (key: string) =>
  useSyncExternalStore(commits.subscribe, () => commits.get(key));

export const stepCommit = (key: string, event: Parameters<typeof commits.step>[1]) =>
  commits.step(key, event);

export const isCommitting = (key: string) => commits.get(key).value === "committing";

/** The tab closed: its commit's late answer is dropped. */
export const forgetCommit = (key: string) => commits.forget(key);

/** A test's teardown. */
export const clearCommits = () => commits.clear();
