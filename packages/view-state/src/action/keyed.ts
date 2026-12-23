/**
 * Snapshots of one machine kept outside any component, keyed by the record each is about. The
 * shape behind `createActionStore`, for a flow that writes its own machine.
 */
import { Equal } from "effect";
import {
  type ActorLogic,
  type AnyStateMachine,
  type EmitExecutableActionObject,
  type EventFromLogic,
  initialTransition,
  type InputFrom,
  isUnhandled,
  type SnapshotFrom,
  transition,
} from "xstate";
import { track } from "./tracked.ts";

/**
 * The events a machine emits, as its `schemas.emitted` types them. xstate's own `EmittedFrom`
 * reads `StateMachine`'s parameters by position, misses since the machine grew two more, and
 * answers any event; the emitted type is also `ActorLogic`'s fifth parameter, which still lines up.
 */
export type EmittedOf<M extends AnyStateMachine> =
  M extends ActorLogic<infer _S, infer _E, infer _I, infer _Y, infer X> ? X : never;

/** What one `step` did: whether the machine took the event, moved, and what it emitted. */
export interface Step<S, X> {
  /** False when the machine ignored the event; nothing else happened then. */
  readonly handled: boolean;
  /**
   * The snapshot's state, context or status changed; only then do listeners hear. Compared by
   * `Equal.equals`: exact-shape plain records, so keep context immutable and free of class instances.
   */
  readonly changed: boolean;
  /** The key's snapshot after the step. */
  readonly snapshot: S;
  /** The events the step emitted (`enq.emit`), in order: the effects for the caller to run. */
  readonly emitted: ReadonlyArray<X>;
}

/** `X` defaults to `unknown`, so `MachineStore<S, E>` holds a machine with or without `emitted`. */
export interface MachineStore<S, E, X = unknown> {
  /** The key's snapshot; one shared initial snapshot for a key never sent to. */
  readonly get: (key: string) => S;
  readonly subscribe: (listener: () => void) => () => void;
  /** Steps the key's machine with `event`; false when the machine ignored it. */
  readonly send: (key: string, event: E) => boolean;
  /** Steps the key's machine with `event` and says what happened, emitted events included. */
  readonly step: (key: string, event: E) => Step<S, X>;
  /** Drops the key's snapshot once its record is gone. */
  readonly forget: (key: string) => void;
  /** Drops every key `drop` accepts (a closed session's records). */
  readonly forgetWhere: (drop: (key: string) => boolean) => void;
  /**
   * Drops every key that has nothing left to do, of those `where` accepts (all by default).
   * Settled means a final state unless `isSettled` says otherwise (a machine reused per key).
   */
  readonly forgetSettled: (
    where?: (key: string) => boolean,
    isSettled?: (snapshot: S) => boolean
  ) => void;
  /**
   * The record behind `from` is now `to` (a saved draft, a renamed file): `to` takes `from`'s
   * snapshot, replacing its own, and `from` starts fresh.
   */
  readonly rekey: (from: string, to: string) => void;
  /** The keys that hold a snapshot of their own, in the order they first did. */
  readonly keys: () => ReadonlyArray<string>;
  /** Drops every key (a test's teardown, a sign-out). */
  readonly clear: () => void;
}

interface Stepped {
  readonly value: unknown;
  readonly context: unknown;
  readonly status: unknown;
}

const moved = (before: Stepped, after: Stepped) =>
  after !== before &&
  (after.status !== before.status ||
    !Equal.equals(after.value, before.value) ||
    !Equal.equals(after.context, before.context));

/** A machine in a final state (or stopped or errored) has nothing left to do. */
const isSettled = (snapshot: Stepped) => snapshot.status !== "active";

const isEmit = (action: { readonly kind: string }): action is EmitExecutableActionObject =>
  action.kind === "emit";

const emittedOf = <X>(actions: ReadonlyArray<{ readonly kind: string }>): X[] =>
  actions.flatMap((action) =>
    // SAFETY: an emit action from this machine's own `transition` carries one of its emitted events.
    isEmit(action) ? [action.event as X] : []
  );

export const createMachineStore = <M extends AnyStateMachine>(
  machine: M,
  ...input: undefined extends InputFrom<M> ? [input?: InputFrom<M>] : [input: InputFrom<M>]
): MachineStore<SnapshotFrom<M>, EventFromLogic<M>, EmittedOf<M>> => {
  type S = SnapshotFrom<M>;

  const initial: S = initialTransition(machine, ...input)[0];
  const snapshots = new Map<string, S>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const get = (key: string) => snapshots.get(key) ?? initial;

  const step = (key: string, event: EventFromLogic<M>): Step<S, EmittedOf<M>> => {
    const before = get(key);
    const result = transition(machine, before, event);

    if (isUnhandled(before, result))
      return { handled: false, changed: false, snapshot: before, emitted: [] };
    const emitted = emittedOf<EmittedOf<M>>(result[1]);
    const changed = moved(before, result[0]);

    if (!changed) return { handled: true, changed, snapshot: before, emitted };
    snapshots.set(key, result[0]);
    notify();

    return { handled: true, changed, snapshot: result[0], emitted };
  };

  const send = (key: string, event: EventFromLogic<M>) => step(key, event).handled;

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

  const forgetSettled = (
    where: (key: string) => boolean = () => true,
    settled: (snapshot: S) => boolean = isSettled
  ) => forgetWhere((key) => settled(get(key)) && where(key));

  const rekey = (from: string, to: string) => {
    if (from === to || (!snapshots.has(from) && !snapshots.has(to))) return;
    const snapshot = snapshots.get(from);

    snapshots.delete(from);

    if (snapshot === undefined) snapshots.delete(to);
    else snapshots.set(to, snapshot);
    notify();
  };

  const keys = () => [...snapshots.keys()];

  const clear = () => forgetWhere(() => true);

  track(clear);

  return { get, subscribe, send, step, forget, forgetWhere, forgetSettled, rekey, keys, clear };
};
