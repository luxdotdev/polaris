/**
 * Interleaving model (ADR 0143) for Settings → Usage's queries (14-4): one Host's queries for
 * two ranges and re-queries, its usage feed saying indexing starts or ends, and the queries'
 * answers in any order. The model keeps what the Host said and when; the view must agree.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Ask } from "@polaris/view-state";
import type { Bucket, RangeDays } from "../model/usage.ts";
import {
  feedChanged,
  feedSeen,
  HostQuery,
  hostQueryOf,
  NO_QUERIES,
  pendingAsk,
  type QueryInput,
  queryAnswered,
  queryFor,
  type UsageQueries,
} from "./usageQueries.ts";

const HOST_KEY = "mac";

const RANGES: ReadonlyArray<RangeDays> = [30, 90];

/** A range's answer carries one bucket per 30 days, so the view shows whose range it holds. */
const bucketsFor = (days: RangeDays): ReadonlyArray<Bucket> =>
  // SAFETY: the model reads only the length; the view never prices these buckets.
  Array.from({ length: days / 30 }, () => ({}) as Bucket);

interface Out {
  readonly ask: Ask<QueryInput>;
  readonly seen: number;
  /** The index's state when the Host answered: what it says, at answer time. */
  readonly days: RangeDays;
}

interface App {
  queries: UsageQueries;
  readonly out: Out[];
  /** The input on show. */
  input: QueryInput;
  /** The Daemon's indexing now. */
  indexing: boolean;
  /** Every word about indexing, in order: from the feed, or from a landed query and when it was asked. */
  clock: number;
  lastFeed: { readonly at: number; readonly indexing: boolean } | null;
  lastLanded: { readonly askedAt: number; readonly indexing: boolean } | null;
  readonly askedAt: Map<number, number>;
}

type Act =
  | { readonly op: "range"; readonly days: RangeDays }
  | { readonly op: "requery" }
  | { readonly op: "feed"; readonly indexing: boolean }
  | { readonly op: "answer"; readonly index: number };

interface Snap {
  readonly shown: {
    readonly tag: string;
    readonly days: number | null;
    readonly indexing: boolean | null;
  };
  readonly days: RangeDays;
  readonly out: number;
  readonly expectIndexing: boolean | null;
}

const ask = (app: App) => {
  const before = app.queries;
  const after = queryFor(before, app.input);

  if (after.asks[HOST_KEY] === before.asks[HOST_KEY]) return;
  app.queries = after;
  const sent = pendingAsk(after, app.input);

  app.askedAt.set(sent.attempt, ++app.clock);
  app.out.push({ ask: sent, seen: feedSeen(after, HOST_KEY), days: app.input.days });
};

const answer = (app: App, index: number) => {
  const [out] = app.out.splice(index, 1);

  if (out === undefined) return;
  const before = app.queries;

  app.queries = queryAnswered(before, out.ask, {
    ok: true,
    value: {
      buckets: bucketsFor(out.days),
      indexing: app.indexing,
      codexbarFound: false,
      feedSeen: out.seen,
    },
  });

  if (app.queries !== before && app.queries.asks[HOST_KEY] !== before.asks[HOST_KEY])
    app.lastLanded = { askedAt: app.askedAt.get(out.ask.attempt) ?? 0, indexing: app.indexing };
};

const usageHost = host<App, Act, null, Snap>({
  open: () => {
    const app: App = {
      queries: NO_QUERIES,
      out: [],
      input: { hostKey: HOST_KEY, days: 30, change: 0 },
      indexing: false,
      clock: 0,
      lastFeed: null,
      lastLanded: null,
      askedAt: new Map(),
    };

    ask(app);

    return app;
  },
  act(app, a) {
    if (a.op === "range") {
      app.input = { ...app.input, days: a.days };
      ask(app);
    } else if (a.op === "requery") {
      app.input = { ...app.input, change: app.input.change + 1 };
      ask(app);
    } else if (a.op === "feed") {
      app.indexing = a.indexing;
      app.queries = feedChanged(app.queries, HOST_KEY, a.indexing);
      app.lastFeed = { at: ++app.clock, indexing: a.indexing };
    } else answer(app, a.index);

    return Promise.resolve(null);
  },
  observe: (app) => {
    const view = hostQueryOf(app.queries, app.input);
    const answered = HostQuery.$is("Answered")(view) ? view : null;
    const { lastFeed, lastLanded } = app;
    // The newer word wins: a feed change after the landed query's ask, or that query's answer.

    const expectIndexing =
      lastLanded === null
        ? null
        : lastFeed !== null && lastFeed.at > lastLanded.askedAt
          ? lastFeed.indexing
          : lastLanded.indexing;

    return {
      shown: {
        tag: view._tag,
        days: answered === null ? null : answered.buckets.length * 30,
        indexing: answered?.indexing ?? null,
      },
      days: app.input.days,
      out: app.out.length,
      expectIndexing,
    };
  },
  close: () => Promise.resolve(),
});

export default test<Act, null, { usage: typeof usageHost }>({
  id: "settings-usage-queries",
  maxSteps: 14,
  concurrency: 2,
  hosts: { usage: usageHost },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      ...RANGES.map((days) => choice<Act>({ op: "range", days }, 2)),
      choice<Act>({ op: "requery" }, 2),
      choice<Act>({ op: "feed", indexing: true }, 2),
      choice<Act>({ op: "feed", indexing: false }, 2),
    ];

    for (let index = 0; index < w.snapshots.usage.out; index++)
      out.push(choice<Act>({ op: "answer", index }, 4));

    return out;
  },
  act(w, a) {
    w.hosts.usage.send(a);
  },
  check(w) {
    const snap = w.snapshots.usage;

    if (snap.shown.days !== null)
      expect(snap.shown.days, "figures-only-ever-for-the-range-on-show").toEqual(snap.days);

    if (snap.shown.indexing !== null && snap.expectIndexing !== null)
      expect(snap.shown.indexing, "indexing-is-the-newest-word").toEqual(snap.expectIndexing);
  },
});
