/**
 * One constellation's watch and what a screen shows for it (17-8, ADR 0145): the stream is a
 * watch asked per constellation and connection epoch, resolved with the Host's Connection State.
 */
import type { ConnectionState, HarnessKind } from "@polaris/protocol";
import {
  type Ask,
  askAgain,
  askFor,
  askOf,
  type AskState,
  askStart,
  askStep,
  type AwayState,
  type FeedState,
  RefusableView,
} from "@polaris/view-state";
import { Data, Option } from "effect";
import type { ConstellationSource } from "./model.ts";

export interface LeadSession {
  readonly harness: HarnessKind;
  readonly model: string | null;
  readonly state: string;
  /** The lead's latest message to the user, and when it started. */
  readonly lastMessage: { readonly text: string; readonly at: string | null } | null;
}

export interface Followed {
  readonly source: ConstellationSource;
  readonly lead: LeadSession | null;
}

/** One subscription's subject: a reconnect is a new epoch of the same constellation. */
export interface FeedInput {
  readonly constellationId: string;
  readonly epoch: number;
}

/** The watch: its error is the Host's refusal of the constellation, in its words. */
export type ConstellationWatch = AskState<FeedInput, Followed, string>;

const sameSubject = (a: FeedInput, b: FeedInput) => a.constellationId === b.constellationId;

export const watchStart = (input: FeedInput): ConstellationWatch => askStart(input);

/**
 * A new subscription for `input`: a try past every earlier one, so an older subscription's late
 * items never land. A reconnect keeps what the constellation had; another one starts empty.
 */
export const watchOpen = (watch: ConstellationWatch, input: FeedInput): ConstellationWatch =>
  askAgain(askFor(watch, input, { sameSubject }));

/** Steps the watch for `ask` only while it is the current subscription. */
export const watchStep = (
  watch: ConstellationWatch,
  ask: Ask<FeedInput>,
  next: (feed: FeedState<Followed, string>) => FeedState<Followed, string>
): ConstellationWatch => askStep(watch, ask, next);

/** What the watch last had for this constellation; never another constellation's. */
export const lastFollowed = (
  watch: ConstellationWatch,
  constellationId: string
): Followed | null =>
  watch.ask.input.constellationId === constellationId ? Option.getOrNull(watch.feed.value) : null;

export const awayLine = (state: AwayState): string => {
  if (state === "offline") return "The host is offline";

  return state === "needs-attention" ? "The host needs attention" : "Reconnecting…";
};

/** Brief reconnects stay quiet: the Host reads as connected until `away` has held. */
export const shownConnection = (state: ConnectionState, away: boolean): ConnectionState =>
  away ? state : "connected";

export type ConstellationShown = Data.TaggedEnum<{
  Loading: Record<never, never>;
  /** The Host is away and nothing of this constellation has arrived. */
  Waiting: { readonly line: string };
  /** The Host refused the constellation; a reconnect asks again. */
  Refused: { readonly message: string };
  /** `stale` is the away line while the Host is away and this is the last of it. */
  Live: { readonly followed: Followed; readonly stale: string | null };
}>;

export const ConstellationShown = Data.taggedEnum<ConstellationShown>();

/** The one view the constellation screen and the Duo span render. */
export const constellationShownOf = (
  watch: ConstellationWatch,
  input: FeedInput,
  connection: ConnectionState
): ConstellationShown =>
  RefusableView.$match(askOf(watch, input, connection, { sameSubject, isRefusal: () => true }), {
    Loading: () => ConstellationShown.Loading(),
    Empty: () => ConstellationShown.Loading(),
    Ready: ({ value }) => ConstellationShown.Live({ followed: value, stale: null }),
    Failed: ({ error }) => ConstellationShown.Refused({ message: error }),
    Refused: ({ error }) => ConstellationShown.Refused({ message: error }),
    Away: ({ connection: away, last }) =>
      Option.match(last, {
        onNone: () => ConstellationShown.Waiting({ line: awayLine(away) }),
        onSome: (followed) => ConstellationShown.Live({ followed, stale: awayLine(away) }),
      }),
  });
