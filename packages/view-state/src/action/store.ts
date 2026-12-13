/**
 * Action machine snapshots kept outside any component, keyed by what the action is on (a
 * Request, a file, a session). A pending action survives an unmount, and one record's outcome
 * never shows on another. Subscribe with `useSyncExternalStore(store.subscribe, () => store.get(key))`.
 */
import { Option } from "effect";
import { createMachineStore, type MachineStore } from "./keyed.ts";
import { type ActionSnapshot, actionMachine } from "./machine.ts";

/** What a task answers: the shape of the Desktop App's IPC `Result`. */
export type Outcome<A, E> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: E };

export interface ActionStoreOptions<E> {
  /** The error for a task that threw or rejected instead of answering, so it never stays pending. */
  readonly defect: (cause: unknown) => E;
}

export interface ActionStore<A, E> extends Pick<
  MachineStore<ActionSnapshot<A, E>, never>,
  "get" | "subscribe" | "forget" | "forgetWhere" | "clear"
> {
  /** Drops every key that isn't pending (idle, done, failed), of those `where` accepts (all by default). */
  readonly forgetSettled: (where?: (key: string) => boolean) => void;
  /**
   * The record behind `from` is now `to` (a saved Request): `to` takes `from`'s snapshot, and a
   * reply in flight for `from` lands on `to`. `to`'s own state and reply are dropped.
   */
  readonly rekey: (from: string, to: string) => void;
  /**
   * Submits, runs `task` and records its answer. `None` when the key was pending (the task is
   * not run) or when the answer was dropped (the key was forgotten meanwhile); else the outcome.
   */
  readonly run: (
    key: string,
    task: () => Promise<Outcome<A, E>>
  ) => Promise<Option.Option<Outcome<A, E>>>;
  /** Back to idle from done or failed (a dismissed error); false while pending or idle. */
  readonly reset: (key: string) => boolean;
}

export const createActionStore = <A, E>(options: ActionStoreOptions<E>): ActionStore<A, E> => {
  const store = createMachineStore(actionMachine<A, E>());
  let attempts = 0;
  /** Each attempt in flight and the key its reply goes to; it follows a `rekey`. */
  const homes = new Map<number, string>();

  const settle = async (task: () => Promise<Outcome<A, E>>): Promise<Outcome<A, E>> => {
    try {
      return await task();
    } catch (cause) {
      return { ok: false, error: options.defect(cause) };
    }
  };

  const run = async (key: string, task: () => Promise<Outcome<A, E>>) => {
    const attempt = ++attempts;

    // Home first: a listener that rekeys during the submit's notification moves it too.
    homes.set(attempt, key);

    if (!store.send(key, { type: "submit", attempt })) {
      homes.delete(attempt);

      return Option.none();
    }

    const outcome = await settle(task);
    const home = homes.get(attempt) ?? key;

    homes.delete(attempt);

    // The machine drops a reply for an attempt the key no longer waits on (forgotten, resubmitted).
    const kept = store.send(
      home,
      outcome.ok
        ? { type: "succeed", attempt, value: outcome.value }
        : { type: "fail", attempt, error: outcome.error }
    );

    return kept ? Option.some(outcome) : Option.none();
  };

  const reset = (key: string) => store.send(key, { type: "reset" });

  const forgetSettled = (where?: (key: string) => boolean) =>
    store.forgetSettled(where, (snapshot) => snapshot.value !== "pending");

  // A reply for `to`'s own attempt still goes to `to`, where the machine ignores it as stale.
  const rekey = (from: string, to: string) => {
    if (from === to) return;

    for (const [attempt, key] of homes) if (key === from) homes.set(attempt, to);
    store.rekey(from, to);
  };

  const { get, subscribe, forget, forgetWhere, clear } = store;

  return { get, subscribe, run, reset, forget, forgetWhere, forgetSettled, rekey, clear };
};
