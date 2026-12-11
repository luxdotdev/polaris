/**
 * A one-shot request with a retry (a Harness check, a Model listing), or a watch with a manual
 * Retry: asked for one input, a reply counts only for that input and that try. Check again asks
 * once more; a new input asks afresh. Resolved like a feed, with `refusableOf`.
 */
import type { ConnectionState } from "@polaris/protocol";
import { Equal, Option } from "effect";
import type { SameInput } from "./answer.ts";
import type { Outcome } from "./action/store.ts";
import {
  feedEnd,
  feedReopen,
  feedStart,
  type FeedState,
  feedValue,
  type RefusableView,
  refusableOf,
  type ResolveOptions,
} from "./resource.ts";

/** One try at asking for `input`; a reply carries the ask it answers. */
export interface Ask<I> {
  readonly input: I;
  readonly attempt: number;
}

export interface AskState<I, A, E> {
  readonly ask: Ask<I>;
  /** What the current ask has seen: its answer, or for a watch each value and its end. */
  readonly feed: FeedState<A, E>;
}

/** Nothing asked yet for `input`. */
export const askStart = <I, A, E>(input: I): AskState<I, A, E> => ({
  ask: { input, attempt: 0 },
  feed: feedStart(),
});

/**
 * The state for `input`: `state` itself while it is for `input`, else a fresh ask whose attempt
 * is past every earlier one, so a late reply to an earlier input never lands.
 */
export const askFor = <I, A, E>(
  state: AskState<I, A, E>,
  input: I,
  same: SameInput<I> = Equal.equals
): AskState<I, A, E> =>
  same(state.ask.input, input)
    ? state
    : { ask: { input, attempt: state.ask.attempt + 1 }, feed: feedStart() };

/** Check again (or Retry a watch): the same input, a new try. The last answer shows until it lands. */
export const askAgain = <I, A, E>(state: AskState<I, A, E>): AskState<I, A, E> => ({
  ask: { input: state.ask.input, attempt: state.ask.attempt + 1 },
  feed: feedReopen(state.feed),
});

const isCurrent = <I>(state: Ask<I>, ask: Ask<I>, same: SameInput<I>) =>
  state.attempt === ask.attempt && same(state.input, ask.input);

/** Steps the feed with `next` only while `ask` is still the current one; else `state` as it was. */
export const askStep = <I, A, E>(
  state: AskState<I, A, E>,
  ask: Ask<I>,
  next: (feed: FeedState<A, E>) => FeedState<A, E>,
  same: SameInput<I> = Equal.equals
): AskState<I, A, E> =>
  isCurrent(state.ask, ask, same) ? { ask: state.ask, feed: next(state.feed) } : state;

/** The one reply to `ask`: its value, or its error, kept only while `ask` is current. */
export const askAnswer = <I, A, E>(
  state: AskState<I, A, E>,
  ask: Ask<I>,
  outcome: Outcome<A, E>,
  same: SameInput<I> = Equal.equals
): AskState<I, A, E> =>
  askStep(
    state,
    ask,
    (feed) =>
      outcome.ok ? feedEnd(feedValue(feed, outcome.value), null) : feedEnd(feed, outcome.error),
    same
  );

/** The current ask has no reply yet (a first ask, or Check again in flight). */
export const isAsking = <I, A, E>(state: AskState<I, A, E>) => Option.isNone(state.feed.end);

export interface AskViewOptions<I, A, E> extends ResolveOptions<A> {
  /** An error retrying can't help; by default none is. */
  readonly isRefusal?: (error: E) => boolean;
  readonly same?: SameInput<I>;
}

/**
 * The view for `input`: Loading at once when `state` was asked for another input, so another
 * input's answer never shows, not even for one render. Away wins, as in `resourceOf`.
 */
export const askOf = <I, A, E>(
  state: AskState<I, A, E>,
  input: I,
  connection: ConnectionState | undefined,
  options: AskViewOptions<I, A, E> = {}
): RefusableView<A, E> =>
  refusableOf(askFor(state, input, options.same).feed, connection, {
    ...options,
    isRefusal: options.isRefusal ?? (() => false),
  });
