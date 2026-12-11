/**
 * Snapshots of one machine kept outside any component, keyed by the record each is about. The
 * shape behind `createActionStore`, for a flow that writes its own machine.
 */
import {
  type AnyStateMachine,
  type EventFromLogic,
  initialTransition,
  type InputFrom,
  isUnhandled,
  type SnapshotFrom,
  transition,
} from "xstate";

export interface MachineStore<S, E> {
  /** The key's snapshot; one shared initial snapshot for a key never sent to. */
  readonly get: (key: string) => S;
  readonly subscribe: (listener: () => void) => () => void;
  /** Steps the key's machine with `event`; false when the machine ignored it. */
  readonly send: (key: string, event: E) => boolean;
  /** Drops the key's snapshot once its record is gone. */
  readonly forget: (key: string) => void;
  /** Drops every key `drop` accepts (a closed session's records). */
  readonly forgetWhere: (drop: (key: string) => boolean) => void;
  /** Drops every key (a test's teardown, a sign-out). */
  readonly clear: () => void;
}

export const createMachineStore = <M extends AnyStateMachine>(
  machine: M,
  ...input: undefined extends InputFrom<M> ? [input?: InputFrom<M>] : [input: InputFrom<M>]
): MachineStore<SnapshotFrom<M>, EventFromLogic<M>> => {
  const initial: SnapshotFrom<M> = initialTransition(machine, ...input)[0];
  const snapshots = new Map<string, SnapshotFrom<M>>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const get = (key: string) => snapshots.get(key) ?? initial;

  const send = (key: string, event: EventFromLogic<M>) => {
    const before = get(key);
    const result = transition(machine, before, event);

    if (isUnhandled(before, result)) return false;
    snapshots.set(key, result[0]);
    notify();

    return true;
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);

    return () => void listeners.delete(listener);
  };

  const forgetWhere = (drop: (key: string) => boolean) => {
    const keys = [...snapshots.keys()].filter(drop);

    for (const key of keys) snapshots.delete(key);

    if (keys.length > 0) notify();
  };

  const forget = (key: string) => forgetWhere((k) => k === key);

  const clear = () => forgetWhere(() => true);

  return { get, subscribe, send, forget, forgetWhere, clear };
};
