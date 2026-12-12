/**
 * Interleaving model (ADR 0143) for Settings → Usage's queries (14-4): one Host's queries for
 * two ranges, re-queries and reconnects, its usage feed saying indexing starts or ends, and the
 * queries' answers, ok or failed, in any order. The model keeps what the Host said; the view agrees.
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
  readonly days: RangeDays;
  /** The index's state when the query was asked: the Host's answer says that, however late. */
  readonly indexing: boolean;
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
  /** The range of the last answer that landed for the range on show, kept across re-queries. */
  held: RangeDays | null;
}

type Act =
  | { readonly op: "range"; readonly days: RangeDays }
  | { readonly op: "requery" }
  | { readonly op: "reconnect" }
  | { readonly op: "feed"; readonly indexing: boolean }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean };

interface Snap {
  readonly shown: {
    readonly tag: string;
    readonly days: number | null;
    readonly indexing: boolean | null;
  };
  readonly days: RangeDays;
  readonly out: number;
  readonly expectIndexing: boolean | null;
  readonly held: RangeDays | null;
}

const ask = (app: App) => {
  const before = app.queries;
  const after = queryFor(before, app.input);

  if (after.asks[HOST_KEY] === before.asks[HOST_KEY]) return;
  app.queries = after;
  const sent = pendingAsk(after, app.input);

  app.askedAt.set(sent.attempt, ++app.clock);
  app.out.push({
    ask: sent,
    seen: feedSeen(after, HOST_KEY),
    days: app.input.days,
    indexing: app.indexing,
  });
};

const answer = (app: App, index: number, ok: boolean) => {
  const [out] = app.out.splice(index, 1);

  if (out === undefined) return;
  const before = app.queries;

  app.queries = queryAnswered(
    before,
    out.ask,
    ok
      ? {
          ok: true,
          value: {
            buckets: bucketsFor(out.days),
            indexing: out.indexing,
            codexbarFound: false,
            feedSeen: out.seen,
          },
        }
      : { ok: false, error: "Timed out" }
  );
  const landed = app.queries.asks[HOST_KEY] !== before.asks[HOST_KEY];

  if (!ok || !landed) return;
  app.lastLanded = { askedAt: app.askedAt.get(out.ask.attempt) ?? 0, indexing: out.indexing };
  app.held = out.days;
};

const usageHost = host<App, Act, null, Snap>({
  open: () => {
    const app: App = {
      queries: NO_QUERIES,
      out: [],
      input: { hostKey: HOST_KEY, epoch: 1, days: 30, change: 0 },
      indexing: false,
      clock: 0,
      lastFeed: null,
      lastLanded: null,
      askedAt: new Map(),
      held: null,
    };

    ask(app);

    return app;
  },
  act(app, a) {
    if (a.op === "range") {
      // Another range is another subject: nothing from the last one stays on show.
      if (a.days !== app.input.days) app.held = null;
      app.input = { ...app.input, days: a.days };
      ask(app);
    } else if (a.op === "requery") {
      app.input = { ...app.input, change: app.input.change + 1 };
      ask(app);
    } else if (a.op === "reconnect") {
      app.input = { ...app.input, epoch: app.input.epoch + 1 };
      ask(app);
    } else if (a.op === "feed") {
      app.indexing = a.indexing;
      app.queries = feedChanged(app.queries, HOST_KEY, a.indexing);
      app.lastFeed = { at: ++app.clock, indexing: a.indexing };
    } else answer(app, a.index, a.ok);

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
      held: app.held,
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
      choice<Act>({ op: "reconnect" }, 1),
      choice<Act>({ op: "feed", indexing: true }, 2),
      choice<Act>({ op: "feed", indexing: false }, 2),
    ];

    for (let index = 0; index < w.snapshots.usage.out; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 4));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    w.hosts.usage.send(a);
  },
  check(w) {
    const snap = w.snapshots.usage;

    if (snap.shown.days !== null)
      expect(snap.shown.days, "figures-only-ever-for-the-range-on-show").toEqual(snap.days);

    if (snap.held !== null)
      expect(snap.shown.tag, "a-failed-or-pending-requery-keeps-the-last-answer").toEqual(
        "Answered"
      );

    if (snap.shown.indexing !== null && snap.expectIndexing !== null)
      expect(snap.shown.indexing, "indexing-is-the-newest-word").toEqual(snap.expectIndexing);
  },
});
