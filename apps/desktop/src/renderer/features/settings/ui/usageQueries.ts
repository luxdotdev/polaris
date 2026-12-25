/**
 * Explicit view state (ADR 0145) for Settings → Usage (13-1, 14-4): each Host's `usage.query`
 * as its own ask, so one slow Host holds back nobody, a failed query is a state, a new range is
 * Loading rather than the old range's rows, and a re-query keeps the last answer on show.
 * Indexing has two writers; the usage feed wins over any query asked before its last change.
 */
import {
  askAnswer,
  askFor,
  askOf,
  askStart,
  type Ask,
  type AskState,
  RefusableView,
} from "@polaris/view-state";
import { Data, Option } from "effect";
import type { Bucket, RangeDays } from "../model/usage.ts";

type PerHost<A> = Readonly<Record<string, A>>;

/** One query: the Host on its connection, the range, and the re-query it is (a feed change bumps it). */
export interface QueryInput {
  readonly hostKey: string;
  /** The Host's connection epoch: a reconnect asks again. */
  readonly epoch: number;
  readonly days: RangeDays;
  readonly change: number;
}

export interface QueryAnswer {
  readonly buckets: ReadonlyArray<Bucket>;
  readonly indexing: boolean;
  readonly codexbarFound: boolean;
  /** The feed's change count when the query was asked. */
  readonly feedSeen: number;
}

export interface UsageQueries {
  readonly asks: PerHost<AskState<QueryInput, QueryAnswer, string>>;
  /** Each Host's usage feed: how many UsageChanged it sent, and whether the last said indexing. */
  readonly feed: PerHost<{ readonly changes: number; readonly indexing: boolean }>;
  /** Hosts heard from since the page opened, by a query answer or the usage feed: any range. */
  readonly heard: PerHost<true>;
}

export const NO_QUERIES: UsageQueries = { asks: {}, feed: {}, heard: {} };

const heardFrom = (queries: UsageQueries, hostKey: string): UsageQueries =>
  queries.heard[hostKey] === true
    ? queries
    : { ...queries, heard: { ...queries.heard, [hostKey]: true } };

/** A re-query of the same Host and range keeps the last answer on show. */
const sameSubject = (a: QueryInput, b: QueryInput) => a.hostKey === b.hostKey && a.days === b.days;

type HostAsk = AskState<QueryInput, QueryAnswer, string>;

const stateFor = (queries: UsageQueries, input: QueryInput): HostAsk =>
  askFor(queries.asks[input.hostKey] ?? askStart<QueryInput, QueryAnswer, string>(input), input, {
    sameSubject,
  });

/** The queries with `input` asked: the ask to send, or `state` as it was when already asked. */
export const queryFor = (queries: UsageQueries, input: QueryInput): UsageQueries => ({
  ...queries,
  asks: { ...queries.asks, [input.hostKey]: stateFor(queries, input) },
});

/** The ask in flight for `input`'s Host. */
export const pendingAsk = (queries: UsageQueries, input: QueryInput): Ask<QueryInput> =>
  stateFor(queries, input).ask;

/** The feed's change count now, to stamp on a query as it is asked. */
export const feedSeen = (queries: UsageQueries, hostKey: string) =>
  queries.feed[hostKey]?.changes ?? 0;

/** The answer to `ask`; dropped unless `ask` is still its Host's newest. */
export const queryAnswered = (
  queries: UsageQueries,
  ask: Ask<QueryInput>,
  outcome:
    | { readonly ok: true; readonly value: QueryAnswer }
    | { readonly ok: false; readonly error: string }
): UsageQueries => {
  const state = queries.asks[ask.input.hostKey];

  if (state === undefined) return queries;
  const heard = outcome.ok ? heardFrom(queries, ask.input.hostKey) : queries;

  return {
    ...heard,
    asks: { ...queries.asks, [ask.input.hostKey]: askAnswer(state, ask, outcome) },
  };
};

/** A batch from the Host's usage feed: its Plan Limits, every known one first, have arrived. */
export const feedHeard = (queries: UsageQueries, hostKey: string): UsageQueries =>
  heardFrom(queries, hostKey);

/** A UsageChanged from the Host's feed. */
export const feedChanged = (
  queries: UsageQueries,
  hostKey: string,
  indexing: boolean
): UsageQueries => ({
  ...heardFrom(queries, hostKey),
  feed: { ...queries.feed, [hostKey]: { changes: feedSeen(queries, hostKey) + 1, indexing } },
});

/** One Host's query for the range on show. */
export type HostQuery = Data.TaggedEnum<{
  Loading: Record<never, never>;
  Failed: { readonly message: string };
  /** An answer for this range, or the last one while a re-query is out or after it failed. */
  Answered: {
    readonly buckets: ReadonlyArray<Bucket>;
    readonly indexing: boolean;
    readonly codexbarFound: boolean;
  };
}>;

export const HostQuery = Data.taggedEnum<HostQuery>();

const answeredOf = (queries: UsageQueries, hostKey: string, answer: QueryAnswer): HostQuery => {
  const feed = queries.feed[hostKey];
  // The feed spoke after this query was asked: its indexing is the newer word.

  const indexing =
    feed !== undefined && feed.changes > answer.feedSeen ? feed.indexing : answer.indexing;

  return HostQuery.Answered({
    buckets: answer.buckets,
    indexing,
    codexbarFound: answer.codexbarFound,
  });
};

export const hostQueryOf = (queries: UsageQueries, input: QueryInput): HostQuery => {
  const state = queries.asks[input.hostKey] ?? askStart<QueryInput, QueryAnswer, string>(input);
  const view = askOf(state, input, "connected", { sameSubject });

  const answered = (last: Option.Option<QueryAnswer>, otherwise: () => HostQuery) =>
    Option.match(last, { onSome: (a) => answeredOf(queries, input.hostKey, a), onNone: otherwise });

  return RefusableView.$match(view, {
    Loading: () => HostQuery.Loading(),
    Empty: () => HostQuery.Loading(),
    Ready: ({ value }) => answeredOf(queries, input.hostKey, value),
    Failed: ({ error, last }) => answered(last, () => HostQuery.Failed({ message: error })),
    Refused: ({ error, last }) => answered(last, () => HostQuery.Failed({ message: error })),
    Away: ({ last }) => answered(last, () => HostQuery.Loading()),
  });
};

/** What a scope (every Host, or one) can say about its figures. */
export type ScopeQuery = Data.TaggedEnum<{
  /** No Host in the scope has answered for this range yet. */
  Loading: Record<never, never>;
  /** Every Host in the scope failed. */
  Failed: { readonly message: string };
  /** At least one Host answered; the others are still out or failed. */
  Answered: { readonly waiting: number; readonly failed: number };
}>;

export const ScopeQuery = Data.taggedEnum<ScopeQuery>();

export const scopeQueryOf = (hosts: ReadonlyArray<HostQuery>): ScopeQuery => {
  const answered = hosts.filter(HostQuery.$is("Answered")).length;
  const waiting = hosts.filter(HostQuery.$is("Loading")).length;
  const failures = hosts.filter(HostQuery.$is("Failed"));

  if (answered > 0) return ScopeQuery.Answered({ waiting, failed: failures.length });

  if (waiting > 0 || failures.length === 0) return ScopeQuery.Loading();

  return ScopeQuery.Failed({ message: failures[0]?.message ?? "" });
};

/** The Tokens card's body: one of these, never two that disagree. */
export type TokensBody = Data.TaggedEnum<{
  Reading: Record<never, never>;
  Failed: { readonly message: string };
  /** Nothing to show yet while a Daemon indexes. */
  Indexing: Record<never, never>;
  Empty: Record<never, never>;
  Figures: { readonly indexing: boolean };
}>;

export const TokensBody = Data.taggedEnum<TokensBody>();

export const tokensBodyOf = (query: ScopeQuery, indexing: boolean, empty: boolean): TokensBody =>
  ScopeQuery.$match(query, {
    Loading: () => TokensBody.Reading(),
    Failed: ({ message }) => TokensBody.Failed({ message }),
    Answered: () => {
      if (!empty) return TokensBody.Figures({ indexing });

      return indexing ? TokensBody.Indexing() : TokensBody.Empty();
    },
  });

/** The Plan limits card's body: from the usage feed, whatever the range's query is doing. */
export type PlanLimitsBody = Data.TaggedEnum<{
  /** No Host in the scope heard from yet: an empty list says nothing. */
  Reading: Record<never, never>;
  /** "No plan limits reported yet." */
  Empty: Record<never, never>;
  /** Nothing to show, and a Host in the scope has its plan limit checks off. */
  Off: Record<never, never>;
  Limits: Record<never, never>;
}>;

export const PlanLimitsBody = Data.taggedEnum<PlanLimitsBody>();

export const planLimitsBodyOf = (heard: boolean, rows: number, off: boolean): PlanLimitsBody => {
  if (rows > 0) return PlanLimitsBody.Limits();

  if (off) return PlanLimitsBody.Off();

  return heard ? PlanLimitsBody.Empty() : PlanLimitsBody.Reading();
};
