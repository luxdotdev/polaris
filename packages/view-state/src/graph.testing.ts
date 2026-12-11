/**
 * Walks a machine with `xstate/graph`: every reachable snapshot and what each event does to it,
 * so a test checks a rule in every reachable state and can render each one.
 */
import {
  type ActorLogic,
  type AnyStateMachine,
  type EventFromLogic,
  initialTransition,
  type InputFrom,
  type SnapshotFrom,
  transition,
} from "xstate";
import { adjacencyMapToArray, getAdjacencyMap } from "xstate/graph";

export interface Edge<S, E> {
  readonly state: S;
  readonly event: E;
  readonly nextState: S;
}

export interface Walk<S, E> {
  /** Each reachable snapshot once, the initial one first. */
  readonly states: ReadonlyArray<S>;
  readonly edges: ReadonlyArray<Edge<S, E>>;
}

export interface WalkOptions<S, E> {
  /** The events tried in every state; include each payload variant that changes the outcome. */
  readonly events: ReadonlyArray<E>;
  /** What makes two snapshots the same state; by default the value and the context as JSON. */
  readonly serialize?: (snapshot: S) => string;
}

const byValueAndContext = (snapshot: { readonly value: unknown; readonly context: unknown }) =>
  JSON.stringify([snapshot.value, snapshot.context]);

export const walkMachine = <M extends AnyStateMachine>(
  machine: M,
  options: WalkOptions<SnapshotFrom<M>, EventFromLogic<M>>,
  ...input: undefined extends InputFrom<M> ? [input?: InputFrom<M>] : [input: InputFrom<M>]
): Walk<SnapshotFrom<M>, EventFromLogic<M>> => {
  type S = SnapshotFrom<M>;

  type E = EventFromLogic<M>;

  const initial: S = initialTransition(machine, ...input)[0];
  const serialize = options.serialize ?? byValueAndContext;

  // The machine as plain logic stepping through `transition`, as `xstate/graph` reads it.
  const logic: ActorLogic<S, E> = {
    transition: (snapshot, event) => [transition(machine, snapshot, event)[0], []],
    initialTransition: () => [initial, []],
    getInitialSnapshot: () => initial,
    getPersistedSnapshot: (snapshot) => snapshot,
  };

  const map = getAdjacencyMap(logic, { events: [...options.events], serializeState: serialize });
  const edges = adjacencyMapToArray(map);
  const states = new Map<string, S>([[serialize(initial), initial]]);

  for (const { nextState } of edges) {
    const key = serialize(nextState);

    if (!states.has(key)) states.set(key, nextState);
  }

  return { states: [...states.values()], edges };
};

/** Renders each reachable state, paired with it, for a test to check what shows. */
export const renderEach = <S, R>(walk: Walk<S, unknown>, render: (snapshot: S) => R) =>
  walk.states.map((snapshot) => ({ snapshot, rendered: render(snapshot) }));
