/**
 * The stats read as a one-shot ask per constellation, revision and connection epoch (17-8): a
 * reply lands only for its own ask, and another constellation's stats never show.
 */
import type { ConnectionState, ConstellationStats } from "@polaris/protocol";
import {
  type Ask,
  askAnswer,
  askFor,
  askOf,
  type AskState,
  askStart,
  isAsking,
  type Outcome,
  RefusableView,
} from "@polaris/view-state";
import { Option } from "effect";

export interface StatsInput {
  readonly constellationId: string;
  readonly revision: number;
  readonly epoch: number;
}

/** The read; its error is the Host's words, or `STATS_UNAVAILABLE`. */
export type StatsAsk = AskState<StatsInput, ConstellationStats, string>;

export type StatsView = RefusableView<ConstellationStats, string>;

/** An older Host refuses a phone `constellation.stats` (NotGranted); the Host's words when it says. */
export const STATS_UNAVAILABLE = "This host needs a newer Polaris to share stats with your phone.";

/** A newer revision or epoch of one constellation keeps its last stats on show until its own read lands. */
const sameSubject = (a: StatsInput, b: StatsInput) => a.constellationId === b.constellationId;

export const statsFor = (state: StatsAsk, input: StatsInput): StatsAsk =>
  askFor(state, input, { sameSubject });

export const statsAsking = (state: StatsAsk, input: StatsInput): boolean =>
  isAsking(state, input, { sameSubject });

export const statsOf = (
  state: StatsAsk,
  input: StatsInput,
  connection: ConnectionState
): StatsView => askOf(state, input, connection, { sameSubject });

/** The stats the chip and the completion card read: the last of this constellation's, else none. */
export const statsShown = (view: StatsView): ConstellationStats | null =>
  RefusableView.$match(view, {
    Loading: () => null,
    Empty: () => null,
    Ready: ({ value }) => value,
    Failed: ({ last }) => Option.getOrNull(last),
    Refused: ({ last }) => Option.getOrNull(last),
    Away: ({ last }) => Option.getOrNull(last),
  });

/** One hook's stats ask outside React: a read opens its ask, and its reply lands only for it. */
export const statsStore = (input: StatsInput) => {
  let state: StatsAsk = askStart(input);
  const listeners = new Set<() => void>();

  const put = (next: StatsAsk) => {
    if (next === state) return;
    state = next;

    for (const listener of listeners) listener();
  };

  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
    /** Only while this input has no reply: a reconnect asks again, an answered read doesn't. */
    asking: (next: StatsInput) => statsAsking(state, next),
    open: (next: StatsInput): Ask<StatsInput> => {
      put(statsFor(state, next));

      return state.ask;
    },
    answer: (ask: Ask<StatsInput>, outcome: Outcome<ConstellationStats, string>) =>
      put(askAnswer(state, ask, outcome)),
  };
};
