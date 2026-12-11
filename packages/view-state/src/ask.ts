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
  /** Rises on every new try, for any input, so a reply to an earlier try never lands. */
  readonly attempt: number;
}

export interface AskState<I, A, E> {
  readonly ask: Ask<I>;
  /** Check again presses for this input; 0 on its first ask (read a cache), reset by a new input. */
  readonly retries: number;
  /** What the current ask has seen: its answer, or for a watch each value and its end. */
  readonly feed: FeedState<A, E>;
}

export interface AskOptions<I> {
  /** When two inputs are the same ask: structurally by default (`Equal.equals`). */
  readonly same?: SameInput<I>;
  /**
   * When two inputs are about the same subject (one Host on another epoch, another environment):
   * a change between them keeps the last answer on show. By default no change does.
   */
  readonly sameSubject?: SameInput<I>;
}

/** Nothing asked yet for `input`. */
export const askStart = <I, A, E>(input: I): AskState<I, A, E> => ({
  ask: { input, attempt: 0 },
  retries: 0,
  feed: feedStart(),
});

const never = () => false;

/**
 * The state for `input`: `state` itself while it is for `input`, else a new try whose attempt is
 * past every earlier one. Its feed keeps the last answer for the same subject, else starts empty.
 */
export const askFor = <I, A, E>(
  state: AskState<I, A, E>,
  input: I,
  options: AskOptions<I> = {}
): AskState<I, A, E> => {
  const { same = Equal.equals, sameSubject = never } = options;

  if (same(state.ask.input, input)) return state;
  const kept = sameSubject(state.ask.input, input);

  return {
    ask: { input, attempt: state.ask.attempt + 1 },
    retries: 0,
    feed: kept ? feedReopen(state.feed) : feedStart(),
  };
};

export interface AskAgainOptions {
  /** `last` (the default) keeps the last answer on show until the new one lands; `none` drops it. */
  readonly keep?: "last" | "none";
}

/** Check again (or Retry a watch): the same input, a new try. */
export const askAgain = <I, A, E>(
  state: AskState<I, A, E>,
  options: AskAgainOptions = {}
): AskState<I, A, E> => ({
  ask: { input: state.ask.input, attempt: state.ask.attempt + 1 },
  retries: state.retries + 1,
  feed: options.keep === "none" ? feedStart() : feedReopen(state.feed),
});

const isCurrent = <I>(state: Ask<I>, ask: Ask<I>, same: SameInput<I>) =>
  state.attempt === ask.attempt && same(state.input, ask.input);

/** Steps the feed with `next` only while `ask` is still the current one; else `state` as it was. */
export const askStep = <I, A, E>(
  state: AskState<I, A, E>,
  ask: Ask<I>,
  next: (feed: FeedState<A, E>) => FeedState<A, E>,
  options: Pick<AskOptions<I>, "same"> = {}
): AskState<I, A, E> =>
  isCurrent(state.ask, ask, options.same ?? Equal.equals)
    ? { ...state, feed: next(state.feed) }
    : state;

/** The one reply to `ask`: its value, or its error, kept only while `ask` is current. */
export const askAnswer = <I, A, E>(
  state: AskState<I, A, E>,
  ask: Ask<I>,
  outcome: Outcome<A, E>,
  options: Pick<AskOptions<I>, "same"> = {}
): AskState<I, A, E> =>
  askStep(
    state,
    ask,
    (feed) =>
      outcome.ok ? feedEnd(feedValue(feed, outcome.value), null) : feedEnd(feed, outcome.error),
    options
  );

/**
 * A one-shot ask for `input` has no reply yet (a first ask, a new input, or Check again in
 * flight). Not for a watch: a live watch never ends, so read `askOf`'s view instead.
 */
export const isAsking = <I, A, E>(
  state: AskState<I, A, E>,
  input: I,
  options: AskOptions<I> = {}
): boolean => Option.isNone(askFor(state, input, options).feed.end);

export interface AskViewOptions<I, A, E> extends ResolveOptions<A>, AskOptions<I> {
  /** An error retrying can't help; by default none is. */
  readonly isRefusal?: (error: E) => boolean;
}

/**
 * The view for `input`: Loading at once when `state` was asked for another subject, so another
 * subject's answer never shows, not even for one render. Away wins, as in `resourceOf`.
 */
export const askOf = <I, A, E>(
  state: AskState<I, A, E>,
  input: I,
  connection: ConnectionState | undefined,
  options: AskViewOptions<I, A, E> = {}
): RefusableView<A, E> =>
  refusableOf(askFor(state, input, options).feed, connection, {
    ...options,
    isRefusal: options.isRefusal ?? (() => false),
  });
