import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PlanLimit, SessionId, UsageStreamItem } from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Queue, Schema, type Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { PlanLimitSink } from "../services.ts";
import { SessionActivity, type SessionLink, UsageSessions } from "./sessions.ts";
import { claudeLine, type FixtureHost, fixtureHost, usageUserClient } from "./testing.ts";
import { UsageIndex, UsageIndexLive, type UsageIndexOptions } from "./UsageIndex.ts";
import { UsageRpcsLive } from "./UsageRpcs.ts";
import { usageWatchFixture } from "./watch.testing.ts";

const hosts: Array<FixtureHost> = [];

afterEach(() => {
  for (const host of hosts.splice(0)) host.cleanup();
});

const session = SessionId.make("session-1");

/** Agent Sessions the test controls: links known up front, and activity it pushes. */
const fakeSessions = (links: ReadonlyArray<SessionLink>, activity: Queue.Queue<SessionActivity>) =>
  Layer.succeed(
    UsageSessions,
    UsageSessions.of({
      current: Effect.succeed(links),
      history: Effect.succeed(links),
      activity: Stream.fromQueue(activity),
    })
  );

const layerFor = (
  host: FixtureHost,
  dbPath: string,
  links: ReadonlyArray<SessionLink>,
  activity: Queue.Queue<SessionActivity>,
  options: UsageIndexOptions = {}
) =>
  UsageRpcsLive.pipe(
    Layer.provideMerge(UsageIndexLive({ env: host.env, dbPath, settleMs: 0, ...options })),
    Layer.provide(fakeSessions(links, activity))
  );

type Services = Layer.Success<ReturnType<typeof layerFor>> | Scope.Scope;

const setup = (links: ReadonlyArray<SessionLink> = [], options: UsageIndexOptions = {}) => {
  const host = fixtureHost();
  hosts.push(host);
  const dbPath = join(host.root, "usage.sqlite");
  const transcript = (name: string) => join(host.claudeProjects, "-code-app", `${name}.jsonl`);

  const run = <A, E>(
    body: (activity: Queue.Queue<SessionActivity>) => Effect.Effect<A, E, Services>
  ) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const activity = yield* Queue.unbounded<SessionActivity>();

          return yield* body(activity).pipe(
            Effect.provide(layerFor(host, dbPath, links, activity, options))
          );
        })
      ).pipe(Effect.provide(TestClock.layer()), Effect.timeout("15 seconds"))
    );

  return { host, dbPath, transcript, run };
};

const day = {
  from: "2026-09-01T00:00:00Z",
  to: "2026-09-02T00:00:00Z",
  harness: null,
  sessionId: null,
};

const limitWith = (usedPercent: number, overrides: Partial<PlanLimit> = {}) =>
  PlanLimit.make({
    provider: "claude",
    account: null,
    source: "harness",
    harness: "claude",
    kind: "five-hour",
    scope: null,
    windowMinutes: 300,
    usedPercent,
    status: "ok",
    resetsAt: "2026-09-01T15:00:00Z",
    observedAt: "2026-09-01T10:00:00Z",
    plan: "max",
    ...overrides,
  });

const limit = (usedPercent: number) => limitWith(usedPercent);

const isUsageChanged = Schema.is(UsageStreamItem.cases.UsageChanged);

const isPlanLimitChanged = Schema.is(UsageStreamItem.cases.PlanLimitChanged);

/** The service's stream without named plans, which it sends ahead of the readings. */
const limitsOnly = (index: UsageIndex["Service"]) =>
  Stream.filter(index.changes(), (item) => !UsageStreamItem.guards.PlanEvidenceChanged(item));

/** Responses in the index file, read beside the Daemon's own connection. */
const rowsIn = (dbPath: string) => {
  const db = new Database(dbPath, { readonly: true });

  try {
    return db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM usage").get()?.n ?? 0;
  } finally {
    db.close();
  }
};

describe("UsageIndex", () => {
  test("a weekly reading carries how much of it a 5-hour window uses, from the history", async () => {
    const { run } = setup();
    const hour = 3_600_000;
    const t0 = Date.parse("2026-09-01T00:00:00Z");
    const iso = (ms: number) => new Date(ms).toISOString();
    const weeklyResets = iso(t0 + 7 * 24 * hour);

    const reported = await run(() =>
      Effect.gen(function* () {
        const sink = yield* PlanLimitSink;
        let weekly = 0;

        // Three finished 5-hour windows, each using 10% of the weekly for 50 points of its own.
        for (const start of [0, 6, 12].map((h) => t0 + h * hour)) {
          for (const [at, session, week] of [
            [start + hour, 10, weekly],
            [start + 4 * hour, 60, weekly + 10],
          ] as const) {
            const observedAt = iso(at);
            yield* sink.report(limitWith(session, { resetsAt: iso(start + 5 * hour), observedAt }));
            yield* sink.report(
              limitWith(week, {
                kind: "weekly",
                windowMinutes: 10_080,
                resetsAt: weeklyResets,
                observedAt,
              })
            );
          }

          weekly += 10;
        }

        // Later, once all three have ended, the weekly moves again.
        yield* sink.report(
          limitWith(35, {
            kind: "weekly",
            windowMinutes: 10_080,
            resetsAt: weeklyResets,
            observedAt: iso(t0 + 20 * hour),
          })
        );

        const client = yield* usageUserClient;
        const known = yield* client["usage.watch"]({}).pipe(Stream.take(2), Stream.runCollect);

        return known.flatMap((i) => (isPlanLimitChanged(i) ? [i.limit] : []));
      })
    );

    expect(reported.find((l) => l.kind === "weekly")?.weeklyPerSession).toBeCloseTo(20);
    expect(reported.find((l) => l.kind === "five-hour")?.weeklyPerSession).toBeNull();
  });

  test("usage.query exposes whether CodexBar was found on this Host", async () => {
    const { run } = setup([], { codexbarFound: Effect.succeed(true) });

    const reply = await run(() =>
      Effect.gen(function* () {
        const client = yield* usageUserClient;

        return yield* client["usage.query"](day);
      })
    );

    expect(reply.codexbarFound).toBe(true);
  });

  test("opens nothing until a Client asks", async () => {
    const { dbPath, run } = setup();

    await run(() => Effect.void);

    expect(existsSync(dbPath)).toBe(false);
  });

  test("a watch for Plan Limits alone reads no logs; the first query starts indexing", async () => {
    const watcher = usageWatchFixture();
    const { host, dbPath, transcript, run } = setup([], { watch: watcher.watch });
    host.append(
      transcript("n"),
      claudeLine({ session: "n", ts: "2026-09-01T10:00:00Z", msg: "a" })
    );

    await run(() =>
      Effect.gen(function* () {
        const sink = yield* PlanLimitSink;
        yield* sink.report(limit(5));
        const client = yield* usageUserClient;
        const first = yield* client["usage.watch"]({}).pipe(Stream.take(1), Stream.runCollect);
        expect(isPlanLimitChanged(first[0])).toBe(true);
        expect(watcher.opened).toEqual([]);
        expect(rowsIn(dbPath)).toBe(0);

        const report = yield* client["usage.query"](day);
        expect(report.buckets.map((bucket) => bucket.tokens.output)).toEqual([20]);
      })
    );
  });

  test("usage.query catches up, and splits Usage Polaris drove from the rest", async () => {
    const { host, transcript, run } = setup([
      { harness: "claude", native: "polaris-native", sessionId: session },
    ]);

    host.append(
      transcript("polaris-native"),
      claudeLine({ session: "polaris-native", ts: "2026-09-01T10:10:00Z", msg: "a" })
    );
    host.append(
      transcript("outside"),
      claudeLine({ session: "outside", ts: "2026-09-01T10:20:00Z", msg: "b", output: 50 })
    );

    const report = await run(() =>
      Effect.gen(function* () {
        const client = yield* usageUserClient;

        return yield* client["usage.query"](day);
      })
    );

    expect(report.indexedAt).not.toBeNull();
    expect(report.buckets.map((b) => [b.hour, b.model, b.sessionId, b.tokens.output])).toEqual([
      ["2026-09-01T10:00:00.000Z", "claude-opus-5-5", null, 50],
      ["2026-09-01T10:00:00.000Z", "claude-opus-5-5", session, 20],
    ]);
  });

  test("usage.query links Muse's per-call tokens and ignores attribution, echo and replay", async () => {
    const native = "01a25c89-e013-76b2-a43a-4f4f4bcf04d5";
    const echo = "01a25c86-c4be-7630-876a-b2a671125434";
    const { host, run, dbPath } = setup([{ harness: "muse", native, sessionId: session }]);

    const log = (id: string) =>
      join(
        host.home,
        ".local",
        "share",
        "muse",
        "sessions",
        "2026",
        "12",
        "09",
        id,
        "session.jsonl"
      );

    const [attribution = "", call = "", echoAttribution = "", echoCall = ""] = (
      await Bun.file(join(import.meta.dir, "fixtures", "muse-session.jsonl")).text()
    ).split("\n");

    host.appendText(log(native), attribution);
    host.appendText(log(echo), `${echoAttribution}\n${echoCall}`);

    await run(() =>
      Effect.gen(function* () {
        const client = yield* usageUserClient;

        const query = {
          from: "2026-12-09T00:00:00Z",
          to: "2026-12-10T00:00:00Z",
          harness: "muse",
          sessionId: null,
        };

        expect((yield* client["usage.query"](query)).buckets).toEqual([]);
        yield* Effect.sync(() => host.appendText(log(native), `${call}\n${call}`));
        const index = yield* UsageIndex;
        yield* index.refresh();
        const report = yield* client["usage.query"](query);
        expect(report.buckets).toMatchObject([
          {
            harness: "muse",
            sessionId: session,
            model: "fixture-model",
            tokens: { input: 70, cacheRead: 30, cacheWrite: 0, output: 20, reasoning: 5 },
          },
        ]);
      })
    );
    expect(rowsIn(dbPath)).toBe(1);
  });

  test("filters by hour range, Harness and Agent Session", async () => {
    const { host, transcript, run } = setup([
      { harness: "claude", native: "n1", sessionId: session },
    ]);

    host.append(
      transcript("n1"),
      claudeLine({ session: "n1", ts: "2026-09-01T09:59:00Z", msg: "a" }),
      claudeLine({ session: "n1", ts: "2026-09-01T12:30:00Z", msg: "b" })
    );

    host.append(
      transcript("n2"),
      claudeLine({ session: "n2", ts: "2026-09-01T12:31:00Z", msg: "c" })
    );

    const [ranged, codex, mine] = await run(() =>
      Effect.gen(function* () {
        const client = yield* usageUserClient;
        const q = client["usage.query"];

        return [
          yield* q({ ...day, from: "2026-09-01T12:15:00Z", to: "2026-09-01T13:00:00Z" }),
          yield* q({ ...day, harness: "codex" }),
          yield* q({ ...day, sessionId: session }),
        ] as const;
      })
    );

    expect(ranged.buckets).toHaveLength(2);
    expect(codex.buckets).toHaveLength(0);
    expect(mine.buckets.map((b) => b.hour)).toEqual([
      "2026-09-01T09:00:00.000Z",
      "2026-09-01T12:00:00.000Z",
    ]);
  });

  test("usage.watch sends known Plan Limits first, then Usage as the watched logs grow", async () => {
    const watcher = usageWatchFixture();
    const { host, transcript, run } = setup([], { watch: watcher.watch });

    const file = host.append(
      transcript("n"),
      claudeLine({ session: "n", ts: "2026-09-01T10:00:00Z", msg: "a" })
    );

    const items = await run(() =>
      Effect.gen(function* () {
        const sink = yield* PlanLimitSink;
        yield* sink.report(limit(10));
        const client = yield* usageUserClient;
        const first = yield* Deferred.make<void>();

        const watching = yield* client["usage.watch"]({}).pipe(
          Stream.tap(() => Deferred.succeed(first, undefined)),
          Stream.take(4),
          Stream.runCollect,
          Effect.forkChild
        );

        yield* Deferred.await(first);
        const index = yield* UsageIndex;
        yield* index.refresh();
        host.append(file, claudeLine({ session: "n", ts: "2026-09-01T11:00:00Z", msg: "b" }));
        watcher.appendPublished(file);
        yield* sink.report(limit(20));

        return yield* Fiber.join(watching);
      })
    );

    expect(isPlanLimitChanged(items[0]) && items[0].limit.usedPercent).toBe(10);
    expect(items.some((i) => isPlanLimitChanged(i) && i.limit.usedPercent === 20)).toBe(true);
    // Only the file watcher indexes the second line: nothing else runs a pass after it.
    const hours = items.flatMap((i) => (isUsageChanged(i) ? i.buckets.map((b) => b.hour) : []));
    expect(hours).toEqual(["2026-09-01T10:00:00.000Z", "2026-09-01T11:00:00.000Z"]);
  });

  test("on Linux the logs are watched one directory at a time, never as a native tree", async () => {
    const watcher = usageWatchFixture("linux");
    const { host, transcript, run } = setup([], { watch: watcher.watch });

    const file = host.append(
      transcript("n"),
      claudeLine({ session: "n", ts: "2026-09-01T10:00:00Z", msg: "a" })
    );

    const items = await run(() =>
      Effect.gen(function* () {
        const client = yield* usageUserClient;
        const sink = yield* PlanLimitSink;
        yield* sink.report(limit(10));
        const ready = yield* Deferred.make<void>();

        const updates = yield* client["usage.watch"]({}).pipe(
          Stream.tap((item) =>
            isPlanLimitChanged(item) ? Deferred.succeed(ready, undefined) : Effect.void
          ),
          Stream.filter(
            (item) =>
              isUsageChanged(item) &&
              item.buckets.some((bucket) => bucket.hour === "2026-09-01T11:00:00.000Z")
          ),
          Stream.runHead,
          Effect.forkChild
        );

        yield* Deferred.await(ready);
        const index = yield* UsageIndex;
        yield* index.refresh();
        host.append(file, claudeLine({ session: "n", ts: "2026-09-01T11:00:00Z", msg: "b" }));
        watcher.appendPublished(file);

        // Only the project directory's own watch can index the second line.
        return yield* Fiber.join(updates);
      })
    );

    expect(items).toMatchObject({ value: { buckets: [{ hour: "2026-09-01T11:00:00.000Z" }] } });
    expect(watcher.opened.map((o) => o.path)).toContain(join(host.claudeProjects, "-code-app"));
    expect(watcher.opened.every((o) => !o.recursive)).toBe(true);
  });

  test("a Turn's end catches the index up; a new cursor moves its Usage to the Agent Session", async () => {
    const { watch } = usageWatchFixture();
    const { host, transcript, run } = setup([], { watch });
    host.append(
      transcript("n"),
      claudeLine({ session: "n", ts: "2026-09-01T10:00:00Z", msg: "a" })
    );

    const [moved, afterTurn] = await run((activity) =>
      Effect.gen(function* () {
        const client = yield* usageUserClient;
        yield* client["usage.query"](day);
        const sink = yield* PlanLimitSink;
        yield* sink.report(limit(10));
        const ready = yield* Deferred.make<void>();
        const updates = yield* Queue.unbounded<UsageStreamItem>();
        yield* client["usage.watch"]({}).pipe(
          Stream.runForEach((item) =>
            isPlanLimitChanged(item)
              ? Deferred.succeed(ready, undefined)
              : Queue.offer(updates, item)
          ),
          Effect.forkChild
        );
        yield* Deferred.await(ready);
        const index = yield* UsageIndex;
        yield* index.refresh();

        yield* Queue.offer(
          activity,
          SessionActivity.Linked({ link: { harness: "claude", native: "n", sessionId: session } })
        );

        const moved = yield* Queue.take(updates);
        host.append(
          transcript("n"),
          claudeLine({ session: "n", ts: "2026-09-01T10:30:00Z", msg: "b" })
        );
        yield* Queue.offer(activity, SessionActivity.TurnEnded({ harness: "claude" }));
        const afterTurn = yield* Queue.take(updates);

        return [moved, afterTurn] as const;
      })
    );

    const buckets = isUsageChanged(moved) ? moved.buckets : [];
    expect(buckets.map((b) => [b.sessionId, b.tokens.output])).toEqual([
      [session, 20],
      [null, 0],
    ]);
    expect(isUsageChanged(afterTurn) && afterTurn.buckets[0]?.tokens.output).toBe(40);
  });

  test("Plan Limits outlive the Daemon", async () => {
    const { run } = setup();

    await run(() => Effect.flatMap(PlanLimitSink, (sink) => sink.report(limit(33))));

    const first = await run(() =>
      Effect.gen(function* () {
        const client = yield* usageUserClient;

        return yield* client["usage.watch"]({}).pipe(Stream.take(1), Stream.runCollect);
      })
    );

    expect(isPlanLimitChanged(first[0]) && first[0].limit.usedPercent).toBe(33);
  });

  test("dispatch reads persisted Plan Limits before a Usage watch, without starting sources", async () => {
    const { run } = setup([], {
      planLimitSeed: Effect.die("cache reads must not seed from a Harness"),
      refreshLimitSources: Effect.die("cache reads must not refresh sources"),
    });

    const reading = limit(100);
    await run(() => Effect.flatMap(PlanLimitSink, (sink) => sink.report(reading)));

    const cached = await run(() => Effect.flatMap(UsageIndex, (usage) => usage.cachedPlanLimits!));
    expect(cached).toEqual([reading]);
  });

  test("reports merge by account across sources and persist separate accounts", async () => {
    const { run } = setup();

    const readings = [
      limit(10),
      limitWith(15, { source: "codexbar", account: "hash-a" }),
      limitWith(25, { source: "codexbar", account: "hash-b" }),
      limitWith(30, { source: "codexbar", observedAt: "2026-09-01T11:00:00Z" }),
      limit(5),
    ];

    const snapshot = () =>
      Effect.flatMap(UsageIndex, (index) =>
        limitsOnly(index).pipe(Stream.take(3), Stream.runCollect)
      );

    const live = await run(() =>
      Effect.gen(function* () {
        const sink = yield* PlanLimitSink;

        for (const reading of readings) yield* sink.report(reading);

        return yield* snapshot();
      })
    );

    const reopened = await run(snapshot);

    const summarize = (items: ReadonlyArray<UsageStreamItem>) =>
      Object.fromEntries(
        items.flatMap((item) =>
          isPlanLimitChanged(item)
            ? [[item.limit.account ?? "accountless", item.limit.usedPercent]]
            : []
        )
      );

    expect(summarize(live)).toEqual({ accountless: 30, "hash-a": 15, "hash-b": 25 });
    expect(summarize(reopened)).toEqual(summarize(live));
  });

  test.each(["codexbar-first", "harness-first"])(
    "a tied Harness reading wins: %s",
    async (order) => {
      const { run } = setup();
      const harness = limit(10);

      const external = limitWith(35, {
        source: "codexbar",
        observedAt: "2026-09-01T10:00:00.000Z",
      });

      const readings = order === "codexbar-first" ? [external, harness] : [harness, external];

      await run(() =>
        Effect.gen(function* () {
          const sink = yield* PlanLimitSink;

          for (const reading of readings) yield* sink.report(reading);
        })
      );

      const first = await run(() =>
        Effect.flatMap(UsageIndex, (index) => Stream.runHead(limitsOnly(index)))
      );

      expect(first).toMatchObject({ value: { limit: { source: "harness", usedPercent: 10 } } });
    }
  );

  test.each([
    ["2026-09-01T10:00:00Z", "2026-09-01T10:00:00.500Z", 20, [{ used: 10 }, { used: 20 }]],
    ["2026-09-01T10:00:00.500Z", "2026-09-01T10:00:00Z", 10, [{ used: 10 }]],
  ])(
    "seed precedence uses the instants: %s then %s",
    async (current, seeded, usedPercent, history) => {
      const { run, dbPath } = setup([], {
        planLimitSeed: Effect.succeed([limitWith(20, { observedAt: seeded })]),
      });

      const first = await run(() =>
        Effect.gen(function* () {
          const sink = yield* PlanLimitSink;
          yield* sink.report(limitWith(10, { observedAt: current }));
          const index = yield* UsageIndex;

          return yield* Stream.runHead(limitsOnly(index));
        })
      );

      expect(first).toMatchObject({ value: { limit: { usedPercent } } });
      using db = new Database(dbPath, { readonly: true });
      expect(db.query("SELECT used FROM plan_limit_history ORDER BY observed").all()).toEqual(
        history
      );
    }
  );

  test("a Client without the capability still watches the legacy windows", async () => {
    const { run } = setup();

    const first = await run(() =>
      Effect.gen(function* () {
        const sink = yield* PlanLimitSink;
        yield* sink.report(limitWith(15, { source: "codexbar", account: "hash-a" }));
        yield* sink.report(limitWith(25, { source: "codexbar", provider: "other", harness: null }));
        yield* sink.report(limit(40));
        const client = yield* usageUserClient;

        return yield* client["usage.watch"]({}).pipe(Stream.runHead);
      })
    );

    expect(first).toMatchObject({ value: { limit: { usedPercent: 40 } } });
  });

  test("an older Client never receives removal frames", async () => {
    const { run } = setup();
    const weekly = limitWith(20, { kind: "weekly" });

    const first = await run(() =>
      Effect.gen(function* () {
        const sink = yield* PlanLimitSink;
        yield* sink.report(weekly);
        yield* sink.noFiveHour({
          provider: weekly.provider,
          account: weekly.account,
          source: weekly.source,
          observedAt: weekly.observedAt,
        });
        const client = yield* usageUserClient;

        return yield* Stream.runHead(client["usage.watch"]({}));
      })
    );

    expect(first).toMatchObject({
      value: UsageStreamItem.cases.PlanLimitChanged.make({ limit: weekly }),
    });
  });

  test("older snapshots cannot remove a newer five-hour window, and a later window can return", async () => {
    const { run } = setup();
    const current = limit(30);

    const snapshots = await run(() =>
      Effect.gen(function* () {
        const sink = yield* PlanLimitSink;
        const index = yield* UsageIndex;

        const absence = {
          provider: current.provider,
          account: current.account,
          source: current.source,
        };

        yield* sink.report(current);
        yield* sink.noFiveHour({ ...absence, observedAt: "2026-09-01T09:59:59Z" });
        const stale = yield* index.planLimits;
        yield* sink.noFiveHour({ ...absence, observedAt: "2026-09-01T10:00:01Z" });
        const removed = yield* index.planLimits;
        yield* sink.report(limitWith(15, { observedAt: "2026-09-01T10:00:02Z" }));

        return [stale, removed, yield* index.planLimits];
      })
    );

    expect(snapshots).toMatchObject([[{ usedPercent: 30 }], [], [{ usedPercent: 15 }]]);
  });

  test("usage.watch seeds Plan Limits from the Harness logs, never over a newer value", async () => {
    let reads = 0;

    const planLimitSeed = Effect.sync(() => {
      reads++;

      return [
        limitWith(5, { observedAt: "2026-09-01T09:00:00Z" }),
        limitWith(7, { provider: "codex", harness: "codex", kind: "weekly" }),
      ];
    });

    const { run } = setup([], { planLimitSeed });

    const items = await run(() =>
      Effect.gen(function* () {
        yield* Effect.flatMap(PlanLimitSink, (sink) => sink.report(limit(40)));
        const client = yield* usageUserClient;
        const watch = client["usage.watch"]({}).pipe(Stream.take(2), Stream.runCollect);
        const first = yield* watch;
        yield* watch;

        return first;
      })
    );

    // A second watch within a minute reuses the read.
    expect(reads).toBe(1);
    expect(
      items.map((i) => (isPlanLimitChanged(i) ? [i.limit.harness, i.limit.usedPercent] : null))
    ).toEqual([
      ["claude", 40],
      ["codex", 7],
    ]);
  });

  test("a later watch reads the logs again: Codex used outside Polaris moves its limits", async () => {
    const readings = [
      limitWith(7, {
        provider: "codex",
        harness: "codex",
        kind: "weekly",
        observedAt: "2026-09-01T10:00:00Z",
      }),
      limitWith(15, {
        provider: "codex",
        harness: "codex",
        kind: "weekly",
        observedAt: "2026-09-02T10:00:00Z",
      }),
    ];

    let reads = 0;
    const planLimitSeed = Effect.sync(() => [readings[Math.min(reads++, 1)]!]);
    const { run } = setup([], { planLimitSeed, seedEveryMs: 0 });

    const [first, second] = await run(() =>
      Effect.gen(function* () {
        const client = yield* usageUserClient;
        const watch = client["usage.watch"]({}).pipe(Stream.take(1), Stream.runCollect);

        return [yield* watch, yield* watch];
      })
    );

    const percent = (items: ReadonlyArray<unknown>) =>
      items.map((i) => (isPlanLimitChanged(i) ? i.limit.usedPercent : null));

    expect(reads).toBe(2);
    expect(percent(first ?? [])).toEqual([7]);
    expect(percent(second ?? [])).toEqual([15]);
  });
});
