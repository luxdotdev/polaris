import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  applyPlanLimitChange,
  type Capability,
  PlanEvidence,
  PlanLimit,
  UsageReport,
  UsageStreamItem,
} from "@polaris/protocol";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { Headers } from "effect/http";
import { Rpc, RpcMessage } from "effect/rpc";
import { ClientCapabilities } from "../engine/rpc.ts";
import { PlanLimitSink } from "../services.ts";
import { lazyUsage } from "../transport/lazyUsage.ts";
import { ConnectionUserAccess } from "../userAccess/connection.ts";
import { emptyCodexBar, LimitSourceCache } from "./sources/cache.ts";
import { UsageSessions } from "./sessions.ts";
import { claudeLine, fixtureHost } from "./testing.ts";
import { type UsageIndexOptions, UsageIndexLive } from "./UsageIndex.ts";
import { UsageRpcs, UsageRpcsLive } from "./UsageRpcs.ts";

const limit = PlanLimit.make({
  provider: "codex",
  account: "synthetic-account-hash",
  source: "codexbar",
  harness: "codex",
  kind: "weekly",
  scope: null,
  windowMinutes: 10_080,
  usedPercent: 18,
  status: "ok",
  resetsAt: null,
  observedAt: "2026-12-07T10:00:00Z",
  plan: null,
});

const watch = UsageRpcs.accessHandler("usage.watch");

const query = UsageRpcs.accessHandler("usage.query");

const request = (client: Rpc.ServerClient) => ({
  client,
  requestId: RpcMessage.RequestId(1),
  headers: Headers.empty,
});

const sessions = (links: UsageSessions["Service"]["current"] = Effect.succeed([])) =>
  Layer.succeed(UsageSessions, { history: links, current: links, activity: Stream.empty });

const run = <A, E>(
  check: Effect.Effect<A, E, Effect.Services<typeof watch> | PlanLimitSink | LimitSourceCache>,
  refreshLimitSources = Effect.void
) => {
  const usage = UsageIndexLive({ dbPath: ":memory:", env: {}, refreshLimitSources }).pipe(
    Layer.provide(sessions())
  );

  return Effect.runPromise(
    check.pipe(Effect.provide(UsageRpcsLive.pipe(Layer.provideMerge(usage))))
  );
};

const client = (
  holds: () => boolean,
  capabilities: ReadonlyArray<Capability> = [
    "usage.plan-limit-sources",
    "usage.plan-limit-removals",
  ]
) =>
  new Rpc.ServerClient(1)
    .annotate(ClientCapabilities, capabilities)
    .annotate(ConnectionUserAccess, {
      holds,
      refused: () => !holds(),
    });

const framesFrom = (handler: Effect.Success<typeof watch>, from: Rpc.ServerClient) => {
  const stream = handler({}, request(from));

  if (!Stream.isStream(stream)) throw new Error("Expected the server handler to return a Stream");

  return stream;
};

const read = (from: Rpc.ServerClient) =>
  Effect.flatMap(watch, (handler) => Stream.runHead(framesFrom(handler, from)));

const ask = (from: Rpc.ServerClient) =>
  Effect.flatMap(query, (handler) =>
    handler(
      {
        from: "2026-12-07T00:00:00Z",
        to: "2026-12-08T00:00:00Z",
        harness: null,
        sessionId: null,
      },
      request(from)
    ).pipe(Effect.map(Schema.decodeUnknownSync(UsageReport)))
  );

const usageFixture = () => {
  const host = fixtureHost();
  const dbPath = join(host.root, "usage.sqlite");
  let passes = 0;
  let seeds = 0;
  let watches = 0;

  const options: UsageIndexOptions = {
    env: host.env,
    dbPath,
    planLimitSeed: Effect.sync(() => {
      seeds++;

      return [];
    }),
    watch: {
      platform: "darwin",
      open: () => {
        watches++;

        return () => undefined;
      },
    },
  };

  const links = Effect.sync(() => {
    passes++;

    return [];
  });

  return {
    dbPath,
    counts: () => ({ passes, seeds, watches }),
    cleanup: host.cleanup,
    append: (msg: string, output: number) =>
      host.append(
        join(host.claudeProjects, "project", "session.jsonl"),
        claudeLine({ ts: "2026-12-07T10:00:00Z", msg, output })
      ),
    run: <A, E>(
      check: Effect.Effect<A, E, Effect.Services<typeof watch | typeof query> | PlanLimitSink>
    ) =>
      Effect.runPromise(
        check.pipe(
          Effect.provide(
            UsageRpcsLive.pipe(
              Layer.provideMerge(lazyUsage(options)),
              Layer.provide(sessions(links))
            )
          )
        )
      ),
  };
};

test("a cache-only usage query leaves a missing index cold", async () => {
  const usage = usageFixture();

  try {
    const report = await usage.run(ask(new Rpc.ServerClient(1)));
    expect(usage.counts().passes).toBe(0);
    expect(report).toMatchObject({ buckets: [], indexedAt: null, indexing: false });
    expect(existsSync(usage.dbPath)).toBe(false);
  } finally {
    usage.cleanup();
  }
});

test("a cache-only usage query returns persisted buckets without refreshing them", async () => {
  const usage = usageFixture();

  try {
    const user = client(() => true);
    usage.append("first", 20);
    const original = await usage.run(ask(user));
    usage.append("second", 10);
    const cached = await usage.run(ask(client(() => false)));
    expect(usage.counts().passes).toBe(1);
    expect(cached).toEqual(original);
    expect(cached.buckets.map((bucket) => bucket.tokens.output)).toEqual([20]);

    const updated = await usage.run(ask(user));
    expect(updated.buckets.map((bucket) => bucket.tokens.output)).toEqual([30]);
    expect(usage.counts().passes).toBe(2);
  } finally {
    usage.cleanup();
  }
});

test("a cache-only usage watch leaves a missing index cold", async () => {
  const usage = usageFixture();

  try {
    const frame = await usage.run(
      read(client(() => false)).pipe(Effect.timeoutOption("10 millis"))
    );

    expect(Option.isNone(frame)).toBe(true);
    expect(usage.counts()).toEqual({ passes: 0, seeds: 0, watches: 0 });
    expect(existsSync(usage.dbPath)).toBe(false);
  } finally {
    usage.cleanup();
  }
});

test.each([false, true])(
  "a cache-only usage watch returns cached limits without log work (index in use: %s)",
  async (used) => {
    const usage = usageFixture();

    try {
      await usage.run(Effect.flatMap(PlanLimitSink, (sink) => sink.report(limit)));
      await usage.run(
        Effect.gen(function* () {
          if (used) yield* ask(client(() => true));

          const first = yield* read(client(() => false));
          yield* Effect.yieldNow;
          expect(usage.counts()).toEqual({ passes: Number(used), seeds: 0, watches: 0 });
          expect(first).toMatchObject({ value: { limit: { account: null, usedPercent: 18 } } });
        })
      );
    } finally {
      usage.cleanup();
    }
  }
);

test("only a usage watch with user access requests a CLI refresh", async () => {
  let refreshes = 0;
  await run(
    Effect.gen(function* () {
      yield* (yield* PlanLimitSink).report(limit);
      const denied = yield* read(client(() => false));
      expect(denied).toMatchObject({ value: { limit: { usedPercent: 18 } } });
      expect(refreshes).toBe(0);
      const allowed = yield* read(client(() => true));
      expect(allowed).toMatchObject({ value: { limit: { usedPercent: 18 } } });
      expect(refreshes).toBe(1);
    }),
    Effect.sync(() => {
      refreshes++;
    })
  );
});

test("usage watch includes the same account hash only while user access is held", () =>
  run(
    Effect.gen(function* () {
      const sink = yield* PlanLimitSink;
      yield* sink.report(limit);
      const handler = yield* watch;
      let allowed = true;

      const frames = yield* framesFrom(
        handler,
        client(() => allowed)
      ).pipe(
        Stream.take(3),
        Stream.tap((frame) =>
          Effect.gen(function* () {
            if (!UsageStreamItem.guards.PlanLimitChanged(frame) || frame.limit.usedPercent !== 18)
              return;
            allowed = false;
            yield* sink.report(
              PlanLimit.make({ ...limit, observedAt: "2026-12-07T11:00:00Z", usedPercent: 19 })
            );
            yield* sink.noFiveHour({ ...limit, observedAt: "2026-12-07T11:00:00Z" });
          })
        ),
        Stream.runCollect
      );

      expect(frames).toMatchObject([
        { limit: { account: limit.account, usedPercent: 18 } },
        { limit: { account: null, usedPercent: 19 } },
        UsageStreamItem.cases.PlanLimitRemoved.make({
          provider: "codex",
          account: null,
          kind: "five-hour",
        }),
      ]);
    })
  ));

test.each([false, true])("only opted-in Clients receive exact window removals: %s", (exact) =>
  run(
    Effect.gen(function* () {
      const sink = yield* PlanLimitSink;
      const cache = yield* LimitSourceCache;

      const retained = PlanLimit.make({
        ...limit,
        account: null,
        source: "harness",
        usedPercent: 12,
      });

      yield* sink.report(retained);
      yield* sink.report(limit);
      const handler = yield* watch;

      const capabilities: Array<Capability> = [
        "usage.plan-limit-sources",
        "usage.plan-limit-removals",
      ];

      if (exact) capabilities.push("usage.plan-limit-window-removals");

      const frames = yield* framesFrom(
        handler,
        client(() => false, capabilities)
      ).pipe(
        Stream.tap((frame) =>
          Effect.gen(function* () {
            if (!UsageStreamItem.guards.PlanLimitChanged(frame) || frame.limit.usedPercent !== 18)
              return;
            yield* cache.reconcile(emptyCodexBar);
            yield* sink.report(
              PlanLimit.make({ ...retained, scope: "heartbeat", usedPercent: 99 })
            );
          })
        ),
        Stream.takeUntil(
          (frame) =>
            UsageStreamItem.guards.PlanLimitChanged(frame) && frame.limit.scope === "heartbeat"
        ),
        Stream.runCollect
      );

      const removed = frames.filter(UsageStreamItem.guards.PlanLimitRemoved);
      expect(removed).toEqual(
        exact
          ? [
              UsageStreamItem.cases.PlanLimitRemoved.make({
                provider: "codex",
                account: null,
                kind: "weekly",
                scope: null,
              }),
            ]
          : []
      );

      if (exact) {
        const windows = frames
          .filter((frame) => !UsageStreamItem.guards.UsageChanged(frame))
          .reduce<ReadonlyArray<PlanLimit>>(applyPlanLimitChange, []);

        expect(windows.find((window) => window.scope === null)).toEqual(retained);
      }
    })
  )
);

const evidenceClient = (holds: boolean, streamed = true) =>
  client(
    () => holds,
    [
      "usage.plan-limit-sources",
      "usage.plan-limit-removals",
      ...(streamed ? (["usage.plan-evidence"] as const) : []),
    ]
  );

const namedPlan = (account: string | null, plan: string, observedAt = "2026-12-07T10:00:00Z") =>
  PlanEvidence.make({ provider: "claude", account, plan, observedAt });

/** What a new watch gets first: everything known, up to a last reading reported to end it. */
const knownTo = (from: Rpc.ServerClient) =>
  Effect.gen(function* () {
    const handler = yield* watch;

    return yield* framesFrom(handler, from).pipe(
      Stream.takeUntil((frame) => UsageStreamItem.guards.PlanLimitChanged(frame)),
      Stream.runCollect
    );
  });

const plansIn = (frames: Iterable<UsageStreamItem>) =>
  [...frames].flatMap((frame) =>
    UsageStreamItem.guards.PlanEvidenceChanged(frame) ? [frame.evidence] : []
  );

const accountless = PlanLimit.make({ ...limit, account: null, source: "harness" });

test("plan evidence with no window reaches a new watch before the readings, only once announced", () =>
  run(
    Effect.gen(function* () {
      const sink = yield* PlanLimitSink;
      yield* sink.reportSnapshot([], undefined, [namedPlan(null, "ultra")]);
      yield* sink.report(accountless);

      expect(plansIn(yield* knownTo(evidenceClient(true)))).toEqual([namedPlan(null, "ultra")]);
      expect(plansIn(yield* knownTo(evidenceClient(true, false)))).toEqual([]);
    })
  ));

test("without user access, a plan named for one account is held back rather than sent unattributed", () =>
  run(
    Effect.gen(function* () {
      const sink = yield* PlanLimitSink;
      yield* sink.reportSnapshot([], undefined, [
        namedPlan("synthetic-account-hash", "ultra"),
        namedPlan(null, "max"),
      ]);
      yield* sink.report(accountless);

      expect(plansIn(yield* knownTo(evidenceClient(false)))).toEqual([namedPlan(null, "max")]);
      expect(plansIn(yield* knownTo(evidenceClient(true)))).toHaveLength(2);
    })
  ));

test("a live watch gets newer plan evidence ahead of its reply's readings, and never older", () =>
  run(
    Effect.gen(function* () {
      const sink = yield* PlanLimitSink;
      yield* sink.report(accountless);
      const handler = yield* watch;

      const frames = yield* framesFrom(handler, evidenceClient(true)).pipe(
        Stream.tap((frame) =>
          UsageStreamItem.guards.PlanLimitChanged(frame) && frame.limit.usedPercent === 18
            ? Effect.gen(function* () {
                yield* sink.reportSnapshot([], undefined, [namedPlan(null, "ultra")]);
                yield* sink.reportSnapshot([], undefined, [
                  namedPlan(null, "max", "2026-12-07T09:00:00Z"),
                ]);
                yield* sink.reportSnapshot(
                  [
                    PlanLimit.make({
                      ...accountless,
                      observedAt: "2026-12-07T11:00:00Z",
                      usedPercent: 19,
                    }),
                  ],
                  undefined,
                  [namedPlan(null, "pro", "2026-12-07T11:00:00Z")]
                );
              })
            : Effect.void
        ),
        Stream.takeUntil(
          (frame) =>
            UsageStreamItem.guards.PlanLimitChanged(frame) && frame.limit.usedPercent === 19
        ),
        Stream.runCollect
      );

      expect(plansIn(frames).map((evidence) => evidence.plan)).toEqual(["ultra", "pro"]);
    })
  ));
