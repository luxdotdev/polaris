/**
 * A Review's diff and Risk Summary (19-1) under interleavings: answers in any order, reconnects
 * and a Teammate's statement refresh mid-load, the reviewed Turn changing, and unmounting.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import type { ClientBlobs, DaemonClient } from "@polaris/client/rpc";
import type { HostInfo, RiskSummary } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import type { LiveHost } from "../runtime/hostConnection.ts";
import { session, turn as turnFixture } from "../thread/daemon.testing.ts";
import { parsePatch } from "./patch.ts";
import { summary } from "./review.testing.ts";
import { createReviewFeeds, type ReviewFeeds, type ReviewFeedsSnapshot } from "./reviewFeeds.ts";
import type { TurnDiff } from "./turnDiff.ts";

type Failure = { readonly message: string };

/** Which Turn the Review shows: one of two ended Turns, or one still working. */
type Reviewed = "t-0" | "t-1" | "working";

interface DiffCall {
  readonly turn: string;
  settled: boolean;
  readonly answer: PromiseWithResolvers<Effect.Effect<TurnDiff, Failure>>;
}

interface Watch {
  readonly turn: string;
  emitted: number;
  /** Emitted while the Host was live: going away stops the watch, so nothing it says after counts. */
  heard: boolean;
  ended: boolean;
  next: PromiseWithResolvers<Stream.Stream<RiskSummary, Failure>>;
}

interface App {
  readonly feeds: ReviewFeeds;
  readonly diffs: DiffCall[];
  readonly watches: Watch[];
  epoch: number;
  away: boolean;
  reviewed: Reviewed;
  /** The calls made since the reviewed Turn last changed: only the newest may show. */
  diffSince: number;
  watchSince: number;
  /** The diff this Turn showed first; a reconnect or a refresh keeps it. */
  keptDiff: number | null;
  keptRisk: boolean;
  refreshReloaded: boolean;
  disposed: { readonly at: ReviewFeedsSnapshot; notified: boolean } | null;
}

type Act =
  | { readonly op: "diff"; readonly index: number; readonly as: "ok" | "fail" | "defect" }
  | { readonly op: "emit"; readonly index: number }
  | { readonly op: "end"; readonly index: number; readonly as: "clean" | "fail" | "defect" }
  | { readonly op: "away" }
  | { readonly op: "back" }
  | { readonly op: "refresh" }
  | { readonly op: "open"; readonly reviewed: Reviewed }
  | { readonly op: "unmount" };

type Shown =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly from: number }
  | { readonly kind: "failed"; readonly from: number | null };

interface Snap {
  readonly away: boolean;
  readonly unmounted: boolean;
  readonly reviewed: Reviewed;
  readonly diff: Shown;
  readonly risk: Shown;
  readonly pendingDiffs: ReadonlyArray<number>;
  readonly openWatches: ReadonlyArray<number>;
  /** The newest call for the reviewed Turn, and whether it is over. */
  readonly latestDiff: { readonly index: number; readonly settled: boolean } | null;
  readonly latestWatch: {
    readonly index: number;
    readonly answered: boolean;
    readonly heard: boolean;
  } | null;
  /** The first watch made for the reviewed Turn since it last changed. */
  readonly watchSince: number;
  readonly keptDiff: number | null;
  readonly keptRisk: boolean;
  readonly refreshReloaded: boolean;
  readonly frozen: boolean;
}

const liveOf = (epoch: number): LiveHost => ({
  epoch,
  // SAFETY: the fake loaders below never call the client or the blobs.
  client: {} as DaemonClient,
  // SAFETY: as above.
  blobs: {} as ClientBlobs,
  // SAFETY: nothing here reads the Host's info.
  host: {} as HostInfo,
  capabilities: [],
  shares: [],
});

/** The diff request `index` answered: one file named after it. */
const filesOf = (index: number): TurnDiff => ({
  others: null,
  files: parsePatch(`diff --git a/d${index}.ts b/d${index}.ts
--- a/d${index}.ts
+++ b/d${index}.ts
@@ -1 +1,2 @@
 x
+y
`).map((diff) => ({ diff, added: 1, removed: 0 })),
});

const turnOf = (reviewed: Reviewed) =>
  reviewed === "working"
    ? turnFixture(2, { status: "working" })
    : turnFixture(reviewed === "t-0" ? 0 : 1, { checkpointAfter: `c-${reviewed}` });

const fromName = (name: string | undefined) => Number(/^[dw](\d+)/.exec(name ?? "")?.[1] ?? NaN);

const shownOf = <A>(
  loaded: ReviewFeedsSnapshot["diff" | "risk"],
  name: (value: A) => string | undefined
): Shown => {
  if (loaded.kind === "loading") return loaded;

  if (loaded.kind === "failed") {
    const from = fromName(loaded.message);

    return { kind: "failed", from: Number.isNaN(from) ? null : from };
  }

  // SAFETY: `name` reads the value of the feed `loaded` came from.
  return { kind: "ready", from: fromName(name(loaded.value as A)) };
};

const sync = (app: App) =>
  app.feeds.sync({
    live: app.away ? null : liveOf(app.epoch),
    connection: app.away ? "reconnecting" : "connected",
    session: session(),
    turn: turnOf(app.reviewed),
  });

const open = (): App => {
  const app: App = {
    feeds: createReviewFeeds({
      diff: (_live, _session, reviewed) => {
        const answer = Promise.withResolvers<Effect.Effect<TurnDiff, Failure>>();
        app.diffs.push({ turn: reviewed.id, settled: false, answer });

        return Effect.flatten(Effect.promise(() => answer.promise));
      },
      risk: (_client, _session, turnId) => {
        const watch: Watch = {
          turn: turnId,
          emitted: 0,
          heard: false,
          ended: false,
          next: Promise.withResolvers(),
        };

        app.watches.push(watch);

        return Stream.unwrap(Effect.promise(() => watch.next.promise));
      },
    }),
    diffs: [],
    watches: [],
    epoch: 1,
    away: false,
    reviewed: "t-0",
    diffSince: 0,
    watchSince: 0,
    keptDiff: null,
    keptRisk: false,
    refreshReloaded: false,
    disposed: null,
  };

  app.feeds.subscribe(() => {
    if (app.disposed !== null) app.disposed.notified = true;
  });
  sync(app);

  return app;
};

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const answerDiff = (app: App, index: number, as: "ok" | "fail" | "defect") => {
  const call = app.diffs[index];

  if (call === undefined || call.settled) return;
  call.settled = true;

  if (as === "ok") call.answer.resolve(Effect.succeed(filesOf(index)));
  else if (as === "fail") call.answer.resolve(Effect.fail({ message: `d${index} failed` }));
  else call.answer.resolve(Effect.die(new Error(`d${index} broke`)));
};

const emit = (app: App, index: number) => {
  const watch = app.watches[index];

  if (watch === undefined || watch.ended) return;
  const value = summary("completed", [], `w${index}#${watch.emitted}`);
  const next = Promise.withResolvers<Stream.Stream<RiskSummary, Failure>>();

  watch.emitted += 1;
  watch.heard ||= !app.away;
  watch.next.resolve(
    Stream.concat(Stream.make(value), Stream.unwrap(Effect.promise(() => next.promise)))
  );
  watch.next = next;
};

const end = (app: App, index: number, as: "clean" | "fail" | "defect") => {
  const watch = app.watches[index];

  if (watch === undefined || watch.ended) return;
  watch.ended = true;

  if (as === "clean") watch.next.resolve(Stream.empty);
  else if (as === "fail") watch.next.resolve(Stream.fail({ message: `w${index} failed` }));
  else watch.next.resolve(Stream.die(new Error(`w${index} broke`)));
};

/** The inputs a render passes change: the Host's connection, or the reviewed Turn. */
const reconnect = (app: App, op: "away" | "back" | "refresh" | "open", reviewed?: Reviewed) => {
  if (op === "open" && reviewed !== undefined && reviewed !== app.reviewed) {
    app.reviewed = reviewed;
    app.diffSince = app.diffs.length;
    app.watchSince = app.watches.length;
    app.keptDiff = null;
    app.keptRisk = false;
  }

  if (op === "away") app.away = true;

  if (op === "back") {
    app.away = false;
    app.epoch += 1;
  }

  const calls = app.diffs.length + app.watches.length;

  sync(app);

  if (op === "refresh" && app.diffs.length + app.watches.length > calls) app.refreshReloaded = true;
};

const run = (app: App, a: Act) => {
  if (app.disposed !== null) {
    if (a.op === "diff") answerDiff(app, a.index, a.as);
    else if (a.op === "emit") emit(app, a.index);
    else if (a.op === "end") end(app, a.index, a.as);

    return;
  }

  if (a.op === "diff") return answerDiff(app, a.index, a.as);

  if (a.op === "emit") return emit(app, a.index);

  if (a.op === "end") return end(app, a.index, a.as);

  if (a.op === "unmount") {
    app.feeds.dispose();
    app.disposed = { at: app.feeds.get(), notified: false };

    return;
  }

  reconnect(app, a.op, a.op === "open" ? a.reviewed : undefined);
};

const newest = <T>(list: ReadonlyArray<T>, since: number) =>
  list.length > since ? { index: list.length - 1, item: list[list.length - 1] } : null;

/** Remembers what this Turn showed first, for the invariant that a reconnect keeps it. */
const remember = (app: App, shown: { readonly diff: Shown; readonly risk: Shown }) => {
  if (app.disposed !== null) return;

  if (app.keptDiff === null && shown.diff.kind === "ready") app.keptDiff = shown.diff.from;

  if (shown.risk.kind === "ready") app.keptRisk = true;
};

const observe = (app: App): Snap => {
  const snapshot = app.feeds.get();
  const diff = shownOf<TurnDiff>(snapshot.diff, ({ files }) => files[0]?.diff.name);
  const risk = shownOf<RiskSummary>(snapshot.risk, (value) => value.note ?? undefined);
  const latestDiff = newest(app.diffs, app.diffSince);
  const latestWatch = newest(app.watches, app.watchSince);
  const kept = { keptDiff: app.keptDiff, keptRisk: app.keptRisk };

  remember(app, { diff, risk });

  return {
    away: app.away,
    unmounted: app.disposed !== null,
    reviewed: app.reviewed,
    diff,
    risk,
    pendingDiffs: app.diffs.flatMap((d, i) => (d.settled ? [] : [i])),
    openWatches: app.watches.flatMap((w, i) => (w.ended ? [] : [i])),
    latestDiff:
      latestDiff === null
        ? null
        : { index: latestDiff.index, settled: latestDiff.item?.settled === true },
    latestWatch:
      latestWatch === null
        ? null
        : {
            index: latestWatch.index,
            answered: latestWatch.item?.heard === true || latestWatch.item?.ended === true,
            heard: latestWatch.item?.heard === true,
          },
    watchSince: app.watchSince,
    ...kept,
    refreshReloaded: app.refreshReloaded,
    frozen:
      app.disposed === null || (!app.disposed.notified && app.feeds.get() === app.disposed.at),
  };
};

const feedsHost = host<App, Act, null, Snap>({
  open,
  act: async (app, a) => {
    run(app, a);
    await settle();

    return null;
  },
  observe,
  close: (app) => app.feeds.dispose(),
});

const OPENABLE: ReadonlyArray<Reviewed> = ["t-0", "t-1", "working"];

const answers = (s: Snap): Choice<Act>[] => [
  ...s.pendingDiffs.flatMap((index) => [
    choice<Act>({ op: "diff", index, as: "ok" }, 3),
    choice<Act>({ op: "diff", index, as: "fail" }),
    choice<Act>({ op: "diff", index, as: "defect" }),
  ]),
  ...s.openWatches.flatMap((index) => [
    choice<Act>({ op: "emit", index }, 3),
    choice<Act>({ op: "end", index, as: "clean" }),
    choice<Act>({ op: "end", index, as: "fail" }),
    choice<Act>({ op: "end", index, as: "defect" }),
  ]),
];

/** The newest call for the reviewed Turn is the only one whose answer may show. */
const checkLatest = (s: Snap) => {
  if (s.diff.kind !== "loading" && s.diff.from !== null)
    assert(
      s.diff.from === s.latestDiff?.index,
      "superseded-diff-never-shows",
      `shows d${s.diff.from}; the newest diff call is ${JSON.stringify(s.latestDiff)}`
    );

  if (s.risk.kind === "loading" || s.risk.from === null) return;
  assert(
    s.risk.from >= s.watchSince,
    "other-turn-risk-never-shows",
    `shows w${s.risk.from}, made before ${s.reviewed} was opened`
  );

  if (s.latestWatch?.heard === true)
    assert(
      s.risk.from === s.latestWatch.index,
      "superseded-risk-never-shows",
      `shows w${s.risk.from}; w${s.latestWatch.index} has answered`
    );
};

/** A loaded Review keeps its diff and its summary across reconnects and refreshes (19-1). */
const checkKept = (s: Snap) => {
  if (s.keptDiff !== null)
    assert(
      s.diff.kind === "ready" && s.diff.from === s.keptDiff,
      "loaded-diff-kept",
      `${s.reviewed} showed d${s.keptDiff}, now ${JSON.stringify(s.diff)}`
    );

  if (s.keptRisk)
    assert(
      s.risk.kind !== "loading",
      "loaded-risk-kept",
      `${s.reviewed} showed a summary, now loading`
    );
  assert(!s.refreshReloaded, "refresh-loads-nothing", "a statement refresh loaded again");
};

/** Connected, a feed whose newest call is over never reads as loading. */
const checkSettled = (s: Snap) => {
  if (s.away || s.reviewed === "working") return;

  if (s.latestDiff?.settled === true)
    assert(s.diff.kind !== "loading", "settled-diff-not-loading", `d${s.latestDiff.index}`);

  if (s.latestWatch?.answered === true)
    assert(s.risk.kind !== "loading", "answered-risk-not-loading", `w${s.latestWatch.index}`);
};

export default test<Act, undefined, { feeds: typeof feedsHost }>({
  id: "mobile-review-feeds",
  maxSteps: 16,
  hosts: { feeds: feedsHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.feeds;
    const list = answers(s);

    if (s.unmounted) return list;
    list.push(choice<Act>({ op: s.away ? "back" : "away" }, 2));

    if (!s.away) list.push(choice<Act>({ op: "refresh" }));

    for (const reviewed of OPENABLE)
      if (reviewed !== s.reviewed) list.push(choice<Act>({ op: "open", reviewed }));
    list.push(choice<Act>({ op: "unmount" }));

    return list;
  },
  act(w, a) {
    w.hosts.feeds.send(a);
  },
  check(w) {
    const s = w.snapshots.feeds;

    if (s.unmounted) {
      assert(s.frozen, "unmounted-sets-nothing", "an answer after unmount changed the Review");

      return;
    }

    if (s.reviewed === "working")
      assert(
        s.diff.kind === "loading" && s.risk.kind === "loading",
        "working-turn-shows-nothing",
        JSON.stringify(s)
      );
    checkLatest(s);
    checkKept(s);
    checkSettled(s);
  },
});
