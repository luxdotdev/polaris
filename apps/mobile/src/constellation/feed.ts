/**
 * One constellation's watch and what a screen shows for it (17-8, ADR 0145): the stream is a
 * watch asked per constellation and connection epoch, resolved with the Host's Connection State.
 */
import type { ConnectionState } from "@polaris/protocol";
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
import { awayLabel } from "../home/model/away.ts";
import { shortHostName } from "../home/model/format.ts";
import type { LeadSession } from "./feed/index.ts";
import type { DigestLedger } from "./feed/ledger.ts";
import type { ConstellationSource } from "./model.ts";

export type { LeadSession } from "./feed/index.ts";

export interface Followed {
  readonly source: ConstellationSource;
  readonly lead: LeadSession | null;
  readonly ledger: DigestLedger;
  /** When this feed lost its connection; stays until a fresh Snapshot arrives. */
  readonly asOf: string | null;
  /** The Host didn't answer the last status read; the feed backs off and tries again (ENG-1681). */
  readonly behind: boolean;
}

/** One subscription's subject: a reconnect is a new epoch of the same constellation. */
export interface FeedInput {
  readonly hostId: string;
  readonly constellationId: string;
  readonly epoch: number;
}

/** The watch: its error is the Host's refusal of the constellation, in its words. */
export type ConstellationWatch = AskState<FeedInput, Followed, string>;

const sameSubject = (a: FeedInput, b: FeedInput) =>
  a.hostId === b.hostId && a.constellationId === b.constellationId;

export const watchStart = (input: FeedInput): ConstellationWatch => askStart(input);

/** Mask another Host's graph before the effect has switched subscriptions. */
export const watchFor = (
  watch: ConstellationWatch,
  hostId: string | undefined,
  constellationId: string
): ConstellationWatch =>
  askFor(watch, {
    hostId: hostId ?? watch.ask.input.hostId,
    constellationId,
    epoch: watch.ask.input.epoch,
  });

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

export const awayLine = (state: AwayState, name: string | null): string =>
  awayLabel(state, name) ?? "";

/** What a graph shown while its feed backs off says (ENG-1681). */
export const BEHIND = "Updates delayed · Polaris keeps trying";

/** Why a connected Host's graph may be old: its new Snapshot isn't in, or its reads go unanswered. */
const staleOf = ({ asOf, behind }: Followed): string | null => {
  if (asOf !== null) return `As of ${asOf}`;

  return behind ? BEHIND : null;
};

/** Brief reconnects stay quiet: the Host reads as connected until `away` has held. */
export const shownConnection = (state: ConnectionState, away: boolean): ConnectionState =>
  state === "reconnecting" && !away ? "connected" : state;

export type ConstellationShown = Data.TaggedEnum<{
  Loading: { readonly line: string };
  /** The Host is away and nothing of this constellation has arrived. */
  Waiting: { readonly line: string };
  /** The Host refused the constellation; a reconnect asks again. */
  Refused: { readonly message: string };
  /** Name the away Host, then date its last graph until the new Snapshot arrives. */
  Live: { readonly followed: Followed; readonly stale: string | null };
}>;

export const ConstellationShown = Data.taggedEnum<ConstellationShown>();

/** How long a connected Host may take over the first Snapshot before the screen says so. */
export const SLOW_LOAD_MS = 10_000;

/** What a constellation still loading says; `slow` once `SLOW_LOAD_MS` has passed (ENG-1799). */
const loadingLine = (slow: boolean, hostName: string | null): string =>
  slow
    ? `Still loading · ${hostName === null ? "the host" : shortHostName(hostName)} is taking longer than usual`
    : "Loading the constellation…";

/** The one view the constellation screen and the Duo Output render. */
export const constellationShownOf = (
  watch: ConstellationWatch,
  input: FeedInput,
  connection: ConnectionState,
  hostName: string | null = null,
  slow = false
): ConstellationShown =>
  RefusableView.$match(askOf(watch, input, connection, { sameSubject, isRefusal: () => true }), {
    Loading: () => ConstellationShown.Loading({ line: loadingLine(slow, hostName) }),
    Empty: () => ConstellationShown.Loading({ line: loadingLine(slow, hostName) }),
    Ready: ({ value }) =>
      ConstellationShown.Live({
        followed: value,
        stale: staleOf(value),
      }),
    Failed: ({ error }) => ConstellationShown.Refused({ message: error }),
    Refused: ({ error }) => ConstellationShown.Refused({ message: error }),
    Away: ({ connection: away, last }) =>
      Option.match(last, {
        onNone: () => ConstellationShown.Waiting({ line: awayLine(away, hostName) }),
        onSome: (followed) =>
          ConstellationShown.Live({ followed, stale: awayLine(away, hostName) }),
      }),
  });
