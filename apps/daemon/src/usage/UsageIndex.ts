/**
 * The Usage index service: incremental passes over the Harness logs, run
 * in the background, in bounded steps, when a Client with user access asks (`usage.query`,
 * `usage.watch`), after each Turn, and on log changes while a Client watches.
 * Token indexing never runs on a timer.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  namedPlanEvidence,
  type PlanEvidence,
  PlanLimit,
  planLimitKey,
  UsageReport,
  UsageStreamItem,
  withPlanEvidence,
} from "@polaris/protocol";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  PubSub,
  Queue,
  Schema,
  type Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { watchRoot } from "../files/search/watch.ts";
import { paths } from "../paths.ts";
import { type PlanLimitObservation, PlanLimitSink } from "../services.ts";
import { type LimitHistory, limitHistory, RETAIN_MS, weeklyPerSession } from "./limitHistory.ts";
import { openUsageDb } from "./db.ts";
import { type Env, GC_EVERY_BYTES, HARNESSES, usageRoots, type UsageHarness } from "./indexer.ts";
import { passScheduler } from "./passes.ts";
import { queryBuckets } from "./query.ts";
import { queryResponses, type UsageResponseQuery } from "./responses.ts";
import { emptyQuota, type UsageQuery, UsageIndex } from "./service.ts";
import { SessionActivity, UsageSessions } from "./sessions.ts";
import { inProcessRunner } from "./runner.ts";
import { planEvidenceIndex } from "./planEvidence.ts";
import { type UsageWriter, writerOver } from "./writer.ts";
import {
  absenceKey,
  accountKey,
  emptyAgy,
  emptyCodexBar,
  LimitSourceCache,
  pruneSource,
  type SourceInventory,
} from "./sources/cache.ts";

export { UsageIndex, type UsageQuery } from "./service.ts";

export interface UsageIndexOptions {
  readonly quotaVersion?: SubscriptionRef.SubscriptionRef<number>;
  /** Where the logs are found (`HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`); the Daemon's by default. */
  readonly env?: Env;
  /** Defaults to `~/.polaris/usage.sqlite`. */
  readonly dbPath?: string;
  /** Collect garbage after this many log bytes read, so a first build stays small (Pi 4). */
  readonly gcEveryBytes?: number;
  /** How long log changes settle before a pass, while watched. */
  readonly settleMs?: number;
  /** How long `usage.query` waits for its pass before answering from what is indexed. */
  readonly answerWithinMs?: number;
  /**
   * Last known Plan Limits from the Harnesses' own logs (ENG-206), read on a
   * new `usage.watch` (at most every `seedEveryMs`) and after a pass over that
   * Harness's logs; they never replace a newer value.
   */
  readonly planLimitSeed?: Effect.Effect<ReadonlyArray<PlanLimit>>;
  /** How long a seed read stands before a new watch reads the logs again. */
  readonly seedEveryMs?: number;
  /** Finds the CLI independently of its on/off setting. No detection provider means not found. */
  readonly codexbarFound?: Effect.Effect<boolean>;
  /** Clears old CodexBar readings before serving the first snapshot when the Host disabled it. */
  readonly codexBarSetting?: Effect.Effect<boolean | null | undefined>;
  /** Clears what every installed tool reported before the first snapshot when the Host turned them off. */
  readonly limitToolsEnabled?: Effect.Effect<boolean> | undefined;
  /** Queues a background refresh after a watch takes its snapshot. */
  readonly refreshLimitSources?: Effect.Effect<void>;
  /** Keeps a Harness's own CLI source polled while the watch lives and `wanted` says so. */
  readonly holdLimitSources?: (wanted: () => boolean) => Effect.Effect<void, never, Scope.Scope>;
  /** How the log roots are watched (`watchRoot`'s policy); tests pass a platform and record the watches. */
  readonly watch?: Pick<NonNullable<Parameters<typeof watchRoot>[2]>, "platform" | "open">;
}

/** A Harness used outside Polaris moves its limits; a watch opened later reads them again. */
const SEED_EVERY_MS = 60_000;

/** Long enough for an incremental pass; a first pass over gigabytes answers with `indexing`. */
const ANSWER_WITHIN_MS = 250;

const Observation = Schema.Struct({
  provider: Schema.String,
  account: Schema.NullOr(Schema.String),
  source: Schema.Literals(["harness", "codexbar"]),
  observedAt: Schema.String,
});

const decodeObservation = Schema.decodeUnknownOption(Schema.fromJsonString(Observation));

const removed = ({ provider, account }: PlanLimitObservation) =>
  UsageStreamItem.cases.PlanLimitRemoved.make({ provider, account, kind: "five-hour" });

const planChanged = (evidence: PlanEvidence) =>
  UsageStreamItem.cases.PlanEvidenceChanged.make({ evidence });

const keepsPlanLimit = (
  next: PlanLimitObservation,
  current: PlanLimitObservation,
  updateHarnessTie = true
) => {
  const delta = Date.parse(next.observedAt) - Date.parse(current.observedAt);

  return (
    delta > 0 ||
    (delta === 0 &&
      next.source === "harness" &&
      (current.source === "codexbar" || updateHarnessTie))
  );
};

const isUsageHarness = (harness: string): harness is UsageHarness =>
  HARNESSES.some((known) => known === harness);

export const makeUsageIndex = Effect.fnUntraced(function* (options: UsageIndexOptions = {}) {
  const sessions = yield* UsageSessions;
  const env = options.env ?? process.env;
  const settleMs = options.settleMs ?? 1_000;
  const answerWithinMs = options.answerWithinMs ?? ANSWER_WITHIN_MS;
  const pubsub = yield* PubSub.unbounded<UsageStreamItem>();
  const wakeups = yield* Queue.unbounded<UsageHarness>();
  const dbPath = options.dbPath ?? join(paths().root, "usage.sqlite");
  // Set once this Daemon has run a pass: before that, a Turn's end doesn't start one.
  let used = false;

  // Opened on first use: an idle Daemon never touches the index.
  let openDb: ReturnType<typeof openUsageDb> | null = null;
  const hasDb = () => openDb !== null || existsSync(dbPath);

  const opened = yield* Effect.cached(
    Effect.sync(() => {
      const db = openUsageDb(dbPath);
      openDb = db;

      return { db, writer: writerOver(db), history: limitHistory(db) };
    })
  );

  // Added before the passes' finalizers, so it runs after them; Windows can't delete an open file.
  yield* Effect.addFinalizer(() => Effect.sync(() => openDb?.close()));

  const indexedAt = Effect.map(opened, ({ writer }) => writer.meta("indexedAt"));

  const passes = yield* passScheduler({
    runner: Effect.map(opened, ({ db, writer }) =>
      inProcessRunner({ db, writer, env, gcEveryBytes: options.gcEveryBytes ?? GC_EVERY_BYTES })
    ),
    publish: (item) => PubSub.publishUnsafe(pubsub, item),
    indexedAt,
    // A new index backfills every cursor from the event store once; later, current ones suffice.
    links: Effect.gen(function* () {
      const { writer } = yield* opened;
      const backfilled = writer.meta("links") !== null;

      return {
        links: yield* backfilled ? sessions.current : sessions.history,
        backfill: !backfilled,
      };
    }),
  });

  const request = (harnesses: ReadonlyArray<UsageHarness>) =>
    Effect.gen(function* () {
      yield* opened;
      used = true;
      yield* Effect.promise(syncWatchers);

      return yield* passes.request(harnesses);
    });

  const refresh = (harnesses: ReadonlyArray<UsageHarness> = HARNESSES) =>
    Effect.flatMap(request(harnesses), Deferred.await);

  const query = Effect.fn("usage.query")(function* (q: UsageQuery, userAccess?: () => boolean) {
    if (userAccess?.() !== false) {
      const done = yield* request(
        q.harness === null ? HARNESSES : HARNESSES.filter((h) => h === q.harness)
      );

      // A quick pass finishes first; a long one goes on in the background.
      yield* Deferred.await(done).pipe(Effect.timeoutOption(answerWithinMs));
    } else if (!hasDb()) {
      return new UsageReport({
        buckets: [],
        indexedAt: null,
        indexing: false,
        codexbarFound: yield* options.codexbarFound ?? Effect.succeed(false),
      });
    }

    const { db, writer } = yield* opened;

    return new UsageReport({
      buckets: queryBuckets(db, {
        from: Date.parse(q.from),
        to: Date.parse(q.to),
        harness: q.harness,
        sessionId: q.sessionId,
      }),
      indexedAt: writer.meta("indexedAt"),
      indexing: passes.isRunning(),
      codexbarFound: yield* options.codexbarFound ?? Effect.succeed(false),
    });
  });

  // Plan Limits (ENG-206): the drivers report them here; the last value of each survives restarts.
  const limits = new Map<string, PlanLimit>();
  const absent = new Map<string, PlanLimitObservation>();
  const plans = planEvidenceIndex();
  const quotaVersion = options.quotaVersion ?? (yield* SubscriptionRef.make(0));
  const quotaChanged = SubscriptionRef.update(quotaVersion, (version) => version + 1);

  const loadedLimits = yield* Effect.cached(
    Effect.gen(function* () {
      const { writer, history } = yield* opened;
      const toolsOff = !(yield* options.limitToolsEnabled ?? Effect.succeed(true));

      const codexBarOff =
        toolsOff || (yield* options.codexBarSetting ?? Effect.succeed(null)) === false;

      for (const limit of writer.planLimits()) limits.set(planLimitKey(limit), limit);

      for (const record of writer.noFiveHour()) {
        const observation = decodeObservation(record);

        if (Option.isSome(observation))
          absent.set(accountKey(observation.value), observation.value);
      }

      plans.load(writer);

      if (toolsOff) pruneSource(emptyAgy, limits, absent, writer, history);

      if (codexBarOff) pruneSource(emptyCodexBar, limits, absent, writer, history);
    })
  );

  const reconcile = Effect.fnUntraced(function* (inventory: SourceInventory) {
    const { writer, history } = yield* opened;
    yield* loadedLimits;
    const changes = pruneSource(inventory, limits, absent, writer, history);

    if (changes.length > 0) {
      yield* quotaChanged;
      yield* PubSub.publishAll(pubsub, changes);
    }
  });

  /** The whole-plan weekly window carries how much of it a 5-hour window uses (the forecast's estimate). */
  const withSessionBurn = (limit: PlanLimit, history: LimitHistory): PlanLimit => {
    if (limit.kind !== "weekly" || limit.scope !== null) return limit;
    const now = Date.parse(limit.observedAt);
    const since = now - RETAIN_MS;

    const key = planLimitKey({ ...limit, kind: "five-hour" });

    if (!limits.has(key)) return PlanLimit.make({ ...limit, weeklyPerSession: null });
    const fiveHour = history.readings(key, since);

    const weekly = history.readings(planLimitKey(limit), since);

    return PlanLimit.make({
      ...limit,
      weeklyPerSession: weeklyPerSession(fiveHour, weekly, now),
    });
  };

  const updateWindow = (reported: PlanLimit, writer: UsageWriter, history: LimitHistory) => {
    const removal = reported.kind === "five-hour" ? absent.get(accountKey(reported)) : undefined;

    if (removal !== undefined && !keepsPlanLimit(reported, removal, false)) return [];
    history.record(reported);
    const key = planLimitKey(reported);
    const previous = limits.get(key);

    const sample =
      previous === undefined || keepsPlanLimit(reported, previous) ? reported : previous;

    const other = sample === reported ? previous : reported;
    const merged = other === undefined ? sample : withPlanEvidence(sample, other);

    if (merged === previous) return [];
    const limit = withSessionBurn(merged, history);
    limits.set(key, limit);
    writer.putPlanLimit(limit);

    return [UsageStreamItem.cases.PlanLimitChanged.make({ limit })];
  };

  const removeFiveHour = (
    observation: PlanLimitObservation,
    writer: UsageWriter,
    history: LimitHistory
  ) => {
    const identity = accountKey(observation);
    const previous = absent.get(identity);

    if (previous && !keepsPlanLimit(observation, previous, false)) return [];
    const known = [...limits.values()].filter((limit) => accountKey(limit) === identity);
    const windows = known.filter((limit) => limit.kind === "five-hour");

    if (windows.some((limit) => !keepsPlanLimit(observation, limit))) return [];
    const keys = windows.map(planLimitKey);
    const weekly = known.find((limit) => limit.kind === "weekly" && limit.scope === null);

    const updated =
      weekly?.weeklyPerSession == null
        ? null
        : PlanLimit.make({ ...weekly, weeklyPerSession: null });

    writer.putMeta(absenceKey(identity), JSON.stringify(observation));
    history.clear(planLimitKey({ ...observation, kind: "five-hour", scope: null }));

    for (const key of keys) {
      writer.deletePlanLimit(key);
      history.clear(key);
      limits.delete(key);
    }

    absent.set(identity, observation);

    if (updated !== null) {
      writer.putPlanLimit(updated);
      limits.set(planLimitKey(updated), updated);

      return [
        removed(observation),
        UsageStreamItem.cases.PlanLimitChanged.make({ limit: updated }),
      ];
    }

    return previous === undefined || keys.length > 0 ? [removed(observation)] : [];
  };

  const reportSnapshot: PlanLimitSink["Service"]["reportSnapshot"] = Effect.fn("usage.planLimit")(
    function* (windows, absence, evidence) {
      const { db, writer, history } = yield* opened;
      yield* loadedLimits;

      const result = db.transaction(() => {
        const removals = absence === undefined ? [] : removeFiveHour(absence, writer, history);
        const measurements = windows.flatMap((window) => updateWindow(window, writer, history));
        const named = evidence.filter((plan) => plans.record(plan, writer)).map(planChanged);

        // Plans first, so no Client reads a reply's windows under the plan before it.
        return [...named, ...removals, ...measurements];
      })();

      if (result.length === 0) return;
      yield* quotaChanged;
      yield* PubSub.publishAll(pubsub, result);
    }
  );

  const reportPlanLimit = (reported: PlanLimit) => {
    const evidence = namedPlanEvidence(reported);

    return reportSnapshot([reported], undefined, evidence === undefined ? [] : [evidence]);
  };

  const noFiveHour = (observation: PlanLimitObservation) => reportSnapshot([], observation, []);

  const seedEveryMs = options.seedEveryMs ?? SEED_EVERY_MS;
  let seededAt = Number.NEGATIVE_INFINITY;

  // `fresh`: read again even if the last read is recent (the logs just changed).
  const seedLimits = (fresh: boolean) =>
    Effect.gen(function* () {
      yield* loadedLimits;
      const now = yield* Clock.currentTimeMillis;

      if (options.planLimitSeed === undefined || (!fresh && now - seededAt < seedEveryMs)) return;
      seededAt = now;

      for (const limit of yield* options.planLimitSeed) {
        const known = limits.get(planLimitKey(limit));

        if (known === undefined || keepsPlanLimit(limit, known, false))
          yield* reportPlanLimit(limit);
      }
    });

  // Watch log roots only while the index is in use and a subscriber can read the logs.
  let watchers: Array<Promise<() => void>> = [];
  const subscribers = new Set<() => boolean>();
  const hasActiveSubscriber = () => [...subscribers].some((hasAccess) => hasAccess());

  /** Resolves once every wanted root is armed (a missing root is skipped). */
  const syncWatchers = (): Promise<void> => {
    const wanted = used && hasActiveSubscriber();

    if (wanted && watchers.length === 0) {
      watchers = usageRoots(env).map(([harness, root]) =>
        watchRoot(
          root,
          () => {
            if (hasActiveSubscriber()) Queue.offerUnsafe(wakeups, harness);
            else void syncWatchers();
          },
          { ...options.watch, includeNonGit: true }
        ).catch(() => () => undefined)
      );
    }

    if (!wanted) {
      for (const watcher of watchers) void watcher.then((stop) => stop());
      watchers = [];
    }

    return Promise.all(watchers).then(() => undefined);
  };

  // Arms in the background; the catch-up `request` below waits for it.
  const watchLogs = (hasAccess: () => boolean) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        subscribers.add(hasAccess);
        void syncWatchers();
      }),
      () =>
        Effect.sync(() => {
          subscribers.delete(hasAccess);
          void syncWatchers();
        })
    );

  const changes: UsageIndex["Service"]["changes"] = (userAccess) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const hasAccess = () => userAccess?.() ?? true;
        const active = hasAccess();

        if (active) {
          yield* watchLogs(hasAccess);

          // Seeded before subscribing, so seeded values come once, with the known ones.
          if (hasAccess()) yield* seedLimits(false);
        } else if (hasDb()) yield* loadedLimits;

        const subscription = yield* PubSub.subscribe(pubsub);

        const known = [
          ...plans.all().map(planChanged),
          ...[...absent.values()].map(removed),
          ...[...limits.values()].map((limit) =>
            UsageStreamItem.cases.PlanLimitChanged.make({ limit })
          ),
        ];

        if (active && userAccess?.() === true) {
          yield* options.refreshLimitSources ?? Effect.void;
          yield* options.holdLimitSources?.(() => userAccess()) ?? Effect.void;
        }

        // Catch up in the background, once the index is in use.
        if (active && used && hasAccess()) yield* request(HARNESSES);

        return Stream.concat(Stream.fromIterable(known), Stream.fromSubscription(subscription));
      })
    );

  // Log changes (while watched) and Turn ends wake a pass, once they settle.
  const settle = Effect.gen(function* () {
    const first = yield* Queue.take(wakeups);
    yield* Effect.sleep(settleMs);
    const rest = yield* Queue.clear(wakeups);
    const harnesses = HARNESSES.filter((h) => h === first || rest.includes(h));
    yield* refresh(harnesses);

    if (harnesses.includes("codex")) yield* seedLimits(true);
  });

  yield* Effect.forkScoped(Effect.forever(settle));

  // After each Turn, and to link new cursors. Only once this Daemon has used the index.
  const follow = Stream.runForEach(sessions.activity, (activity) =>
    used
      ? SessionActivity.$match(activity, {
          TurnEnded: ({ harness }) =>
            Effect.sync(() => {
              if (isUsageHarness(harness)) Queue.offerUnsafe(wakeups, harness);
            }),
          Linked: ({ link: next }) => passes.link([next]),
        })
      : Effect.void
  );

  yield* Effect.forkScoped(Effect.forever(follow));

  const planLimits = Effect.sync(() => [...limits.values()]);

  const responses = Effect.fn("usage.responses")(function* (q: UsageResponseQuery) {
    const done = yield* request(HARNESSES);
    yield* Deferred.await(done).pipe(Effect.timeoutOption(answerWithinMs));
    const { db, writer } = yield* opened;

    return {
      responses: queryResponses(db, q),
      indexedAt: writer.meta("indexedAt"),
      indexing: passes.isRunning(),
    };
  });

  const cachedPlanLimits = Effect.suspend(() =>
    hasDb() ? Effect.andThen(loadedLimits, planLimits) : Effect.succeed([])
  );

  const service = UsageIndex.of({
    refresh,
    query,
    responses,
    changes,
    planLimits,
    cachedPlanLimits,
    cachedQuota: Effect.suspend(() =>
      hasDb()
        ? Effect.andThen(
            loadedLimits,
            Effect.sync(() => ({ limits: [...limits.values()], plans: plans.all() }))
          )
        : Effect.succeed(emptyQuota)
    ),
    quotaVersion,
  });

  return {
    service,
    planLimits: PlanLimitSink.of({ report: reportPlanLimit, reportSnapshot, noFiveHour }),
    reconcile,
  };
});

export const UsageIndexLive = (options: UsageIndexOptions = {}) =>
  Layer.effectContext(
    Effect.map(makeUsageIndex(options), ({ service, planLimits, reconcile }) =>
      Context.make(UsageIndex, service).pipe(
        Context.add(PlanLimitSink, planLimits),
        Context.add(LimitSourceCache, LimitSourceCache.of({ reconcile }))
      )
    )
  );
