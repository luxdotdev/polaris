/**
 * What a view shows for something it reads from a Host: one tagged value resolved from what the
 * feed (or store) has seen and the Host's Connection State, so a watch that ends while the Host
 * is away is a state, not silence.
 */
import type { ConnectionState } from "@polaris/protocol";
import { Data, Option } from "effect";

/** The Connection States in which a Host is away: every one but `connected`. */
export type AwayState = Exclude<ConnectionState, "connected">;

export type ResourceView<A, E> = Data.TaggedEnum<{
  /** Nothing has arrived yet and the Host is connected. */
  Loading: Record<never, never>;
  Ready: { readonly value: A };
  /** It arrived, or the feed ended cleanly, with nothing in it. */
  Empty: Record<never, never>;
  /** The feed ended with an error while the Host was connected; `last` is what it had. */
  Failed: { readonly error: E; readonly last: Option.Option<A> };
  /** The Host is away: whatever the feed did, this shows; `last` is what it had. */
  Away: { readonly connection: AwayState; readonly last: Option.Option<A> };
}>;

interface ResourceViewDef extends Data.TaggedEnum.WithGenerics<2> {
  readonly taggedEnum: ResourceView<this["A"], this["B"]>;
}

export const ResourceView = Data.taggedEnum<ResourceViewDef>();

/** What one watch (or one request) has seen so far: the folded value and how it ended. */
export interface FeedState<A, E> {
  readonly value: Option.Option<A>;
  /** `Some(None)`: ended cleanly. `Some(Some(e))`: ended with an error. */
  readonly end: Option.Option<Option.Option<E>>;
}

/** A watch just opened: nothing seen. Start one on each new watch (each epoch). */
export const feedStart = <A, E>(): FeedState<A, E> => ({
  value: Option.none(),
  end: Option.none(),
});

/**
 * The same watch opened again (a new epoch after a reconnect): what it had stays, its end is
 * cleared, so it resolves to Ready on the last value (or Loading) and never to the old Failed.
 */
export const feedReopen = <A, E>(state: FeedState<A, E>): FeedState<A, E> => ({
  value: state.value,
  end: Option.none(),
});

/** A value arrived; one after an end opens the feed again. */
export const feedValue = <A, E>(_state: FeedState<A, E>, value: A): FeedState<A, E> => ({
  value: Option.some(value),
  end: Option.none(),
});

/** The watch ended, with `error` or cleanly (`null`). What it had stays. */
export const feedEnd = <A, E>(state: FeedState<A, E>, error: E | null): FeedState<A, E> => ({
  value: state.value,
  end: Option.some(Option.fromNullishOr(error)),
});

/**
 * The Host's away state, or null when it is connected. A Host with no Connection State yet reads
 * as `unknown`: offline by default, or `"connected"` for a view that waits on its feed instead.
 */
export const awayOf = (
  connection: ConnectionState | undefined,
  unknown: ConnectionState = "offline"
): AwayState | null => {
  const state = connection ?? unknown;

  return state === "connected" ? null : state;
};

export interface ResolveOptions<A> {
  /** A value that counts as nothing to show (an empty list), resolved to `Empty`. */
  readonly isEmpty?: (value: A) => boolean;
  /** What a Host with no Connection State yet reads as (`awayOf`); offline by default. */
  readonly unknownHost?: ConnectionState;
}

const readyOrEmpty = <A, E>(value: A, options: ResolveOptions<A>): ResourceView<A, E> =>
  options.isEmpty?.(value) === true ? ResourceView.Empty() : ResourceView.Ready({ value });

/**
 * The view for a feed and its Host's Connection State. Away wins over everything, so an end that
 * arrives after the Host dropped never reads as a failure. A Host with no state yet is offline,
 * unless `unknownHost` says otherwise.
 */
export const resourceOf = <A, E>(
  feed: FeedState<A, E>,
  connection: ConnectionState | undefined,
  options: ResolveOptions<A> = {}
): ResourceView<A, E> => {
  const away = awayOf(connection, options.unknownHost);

  if (away !== null) return ResourceView.Away({ connection: away, last: feed.value });

  const error = Option.flatten(feed.end);

  if (Option.isSome(error)) return ResourceView.Failed({ error: error.value, last: feed.value });

  if (Option.isSome(feed.value)) return readyOrEmpty(feed.value.value, options);

  return Option.isSome(feed.end) ? ResourceView.Empty() : ResourceView.Loading();
};

export type RefusableView<A, E> = Data.TaggedEnum<{
  Loading: Record<never, never>;
  Ready: { readonly value: A };
  Empty: Record<never, never>;
  /** It failed in a way trying again may help: offer Retry. */
  Failed: { readonly error: E; readonly last: Option.Option<A> };
  /** The Host refused it (unsupported, not allowed): trying again can't help, so no Retry. */
  Refused: { readonly error: E; readonly last: Option.Option<A> };
  Away: { readonly connection: AwayState; readonly last: Option.Option<A> };
}>;

interface RefusableViewDef extends Data.TaggedEnum.WithGenerics<2> {
  readonly taggedEnum: RefusableView<this["A"], this["B"]>;
}

export const RefusableView = Data.taggedEnum<RefusableViewDef>();

export interface RefusalOptions<A, E> extends ResolveOptions<A> {
  /** An error the Host meant (an old Daemon, a refused feed), as opposed to one a retry may fix. */
  readonly isRefusal: (error: E) => boolean;
}

/**
 * `resourceOf`, with a refusal told apart from a failure: Failed offers Retry, Refused says why
 * and doesn't. Away still wins over both.
 */
export const refusableOf = <A, E>(
  feed: FeedState<A, E>,
  connection: ConnectionState | undefined,
  options: RefusalOptions<A, E>
): RefusableView<A, E> => {
  const view = resourceOf(feed, connection, options);

  if (!ResourceView.$is("Failed")(view) || !options.isRefusal(view.error)) return view;

  return RefusableView.Refused({ error: view.error, last: view.last });
};
