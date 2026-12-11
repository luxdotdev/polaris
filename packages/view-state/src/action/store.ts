/**
 * Action machine snapshots kept outside any component, keyed by what the action is on (a
 * Request, a file, a session). A pending action survives an unmount, and one record's outcome
 * never shows on another. Subscribe with `useSyncExternalStore(store.subscribe, () => store.get(key))`.
 */
import { Option } from "effect";
import { initialTransition, isUnhandled, transition } from "xstate";
import { type ActionEvent, type ActionSnapshot, actionMachine } from "./machine.ts";

/** What a task answers: the shape of the Desktop App's IPC `Result`. */
export type Outcome<A, E> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: E };

export interface ActionStoreOptions<E> {
  /** The error for a task that threw or rejected instead of answering, so it never stays pending. */
  readonly defect: (cause: unknown) => E;
}

export interface ActionStore<A, E> {
  /** The key's snapshot; one shared idle snapshot for a key never sent to. */
  readonly get: (key: string) => ActionSnapshot<A, E>;
  readonly subscribe: (listener: () => void) => () => void;
  /** Sends `event` to the key's machine; false when the machine ignored it. */
  readonly send: (key: string, event: ActionEvent<A, E>) => boolean;
  /**
   * Submits, runs `task` and records its answer. While the key is pending the task is not run
   * and the result is `None`; otherwise it is the task's outcome.
   */
  readonly run: (
    key: string,
    task: () => Promise<Outcome<A, E>>
  ) => Promise<Option.Option<Outcome<A, E>>>;
  /** Drops the key's snapshot once its record is gone; a pending reply is then ignored. */
  readonly forget: (key: string) => void;
}

export const createActionStore = <A, E>(options: ActionStoreOptions<E>): ActionStore<A, E> => {
  const machine = actionMachine<A, E>();
  const initial = initialTransition(machine)[0];
  const snapshots = new Map<string, ActionSnapshot<A, E>>();
  const listeners = new Set<() => void>();
  let attempts = 0;

  const get = (key: string) => snapshots.get(key) ?? initial;

  const send = (key: string, event: ActionEvent<A, E>) => {
    const before = get(key);
    const result = transition(machine, before, event);

    if (isUnhandled(before, result)) return false;
    snapshots.set(key, result[0]);

    for (const listener of listeners) listener();

    return true;
  };

  const settle = async (task: () => Promise<Outcome<A, E>>): Promise<Outcome<A, E>> => {
    try {
      return await task();
    } catch (cause) {
      return { ok: false, error: options.defect(cause) };
    }
  };

  const run = async (key: string, task: () => Promise<Outcome<A, E>>) => {
    const attempt = ++attempts;

    if (!send(key, { type: "submit", attempt })) return Option.none();
    const outcome = await settle(task);

    // The machine drops a reply for an attempt the key no longer waits on (forgotten, resubmitted).
    send(
      key,
      outcome.ok
        ? { type: "succeed", attempt, value: outcome.value }
        : { type: "fail", attempt, error: outcome.error }
    );

    return Option.some(outcome);
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);

    return () => void listeners.delete(listener);
  };

  const forget = (key: string) => {
    if (!snapshots.delete(key)) return;

    for (const listener of listeners) listener();
  };

  return { get, subscribe, send, run, forget };
};
