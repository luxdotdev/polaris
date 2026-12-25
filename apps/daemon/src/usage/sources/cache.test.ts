import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { applyPlanLimitChange, PlanLimit, planLimitKey, UsageStreamItem } from "@polaris/protocol";
import { Clock, Effect, Layer, type Scope, Stream } from "effect";
import { PlanLimitSink } from "../../services.ts";
import { hostSettings } from "../../settings/index.ts";
import { lazyUsage } from "../../transport/lazyUsage.ts";
import { UsageIndex } from "../service.ts";
import { limitSourceSettings } from "./settings.ts";
import {
  agyUsedIn,
  EMAIL,
  fakeSource,
  manualPollClock,
  RESET,
  SIGNED_OUT,
  sourceSessions,
  withSourcePath,
} from "./testing.ts";

const observedAt = "2026-12-07T09:00:00Z";

const native = PlanLimit.make({
  provider: "claude",
  source: "harness",
  account: null,
  harness: "claude",
  kind: "five-hour",
  scope: null,
  plan: null,
  usedPercent: 12,
  status: "ok",
  windowMinutes: 300,
  resetsAt: RESET,
  observedAt,
});

const fixture = (root: string) => {
  const dbPath = join(root, "usage.sqlite");
  const options = { dbPath, env: { HOME: root, CODEX_HOME: root } };
  const settingsPath = join(root, "host-settings.json");
  const settings = hostSettings(settingsPath);

  const withCli = lazyUsage(options, {
    env: agyUsedIn(root),
    fallbackDirs: [],
    ...limitSourceSettings(() => settingsPath),
  }).pipe(Layer.provide(sourceSessions));

  return { dbPath, withCli, settings };
};

const reply = (
  root: string,
  source: "agy" | "codexbar",
  value: ReturnType<typeof agy> | ReadonlyArray<ReturnType<typeof provider>>
) => fakeSource(root, source, `process.stdout.write(${JSON.stringify(JSON.stringify(value))});`);

const provider = (name: string, usedPercent: number) => ({
  provider: name,
  usage: {
    accountEmail: EMAIL,
    secondary: { usedPercent, windowMinutes: 10_080, resetsAt: RESET },
  },
});

const agy = (name: string, remaining_fraction: number) => ({
  status: "SUCCESS",
  command: {
    data: {
      groups: [{ name, buckets: [{ remaining_fraction, window: "weekly", reset_time: RESET }] }],
    },
  },
});

const changed = (item: UsageStreamItem, used: number) =>
  UsageStreamItem.guards.PlanLimitChanged(item) && item.limit.usedPercent === used;

const reduced = (frames: ReadonlyArray<UsageStreamItem>) =>
  frames
    .filter((frame) => !UsageStreamItem.guards.UsageChanged(frame))
    .reduce<ReadonlyArray<PlanLimit>>(applyPlanLimitChange, []);

const storedKeys = (dbPath: string) => {
  using db = new Database(dbPath, { readonly: true });

  return {
    limits: db.query("SELECT key FROM plan_limits ORDER BY key").all(),
    history: db.query("SELECT DISTINCT key FROM plan_limit_history ORDER BY key").all(),
    absences: db
      .query<{ provider: string }, []>(
        "SELECT json_extract(value, '$.provider') AS provider FROM meta WHERE key LIKE 'plan-limit-no-five-hour:%' ORDER BY key"
      )
      .all(),
  };
};

const run = <A, E>(program: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program));

test.skipIf(process.platform === "win32").each(["agy", "codexbar"] as const)(
  "%s prunes disappeared windows and history from the cache and live feed",
  (source) =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const { dbPath, withCli } = fixture(root);
        const { clock, advance } = yield* manualPollClock;
        const previous = source === "agy" ? agy("Gemini", 0.75) : [provider("openrouter", 25)];
        const next = source === "agy" ? agy("Gemini Models", 0.5) : [provider("kimi", 50)];
        reply(root, source, previous);

        const limits = yield* Effect.gen(function* () {
          const index = yield* UsageIndex;
          yield* (yield* PlanLimitSink).report(native);
          yield* index
            .changes(() => true)
            .pipe(
              Stream.takeUntil((item) => changed(item, 25)),
              Stream.runDrain
            );
          reply(root, source, next);
          advance(60_000);

          const frames = yield* index
            .changes(() => true)
            .pipe(
              Stream.takeUntil(
                (item) => UsageStreamItem.guards.PlanLimitRemoved(item) && item.kind === "weekly"
              ),
              Stream.runCollect
            );

          expect(frames.some((item) => changed(item, 25))).toBe(true);
          expect(reduced(frames)).toEqual([
            native,
            expect.objectContaining({ kind: "weekly", usedPercent: 50 }),
          ]);

          return yield* index.planLimits;
        }).pipe(Effect.provide(withCli), Effect.provideService(Clock.Clock, clock));

        const expected = limits
          .map(planLimitKey)
          .toSorted()
          .map((key) => ({ key }));

        expect(limits).toHaveLength(2);
        const stored = storedKeys(dbPath);
        expect(stored.limits).toEqual(expected);
        expect(stored.history).toEqual(expected);
        expect(stored.absences.map(({ provider }) => provider)).toEqual(
          source === "agy" ? [] : ["kimi"]
        );
      })
    )
);

test.skipIf(process.platform === "win32")(
  "signing out of Antigravity CLI drops its windows and history, and no other source's (V-29)",
  () =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const { dbPath, withCli } = fixture(root);
        const { clock, advance } = yield* manualPollClock;
        reply(root, "agy", agy("Gemini", 0.75));

        yield* Effect.gen(function* () {
          const index = yield* UsageIndex;
          const watch = index.changes(() => true);
          yield* (yield* PlanLimitSink).report(native);
          yield* watch.pipe(
            Stream.takeUntil((item) => changed(item, 25)),
            Stream.runDrain
          );
          fakeSource(root, "agy", `console.error(${JSON.stringify(SIGNED_OUT)}); process.exit(1);`);
          advance(60_000);
          yield* watch.pipe(
            Stream.takeUntil(UsageStreamItem.guards.PlanLimitRemoved),
            Stream.runDrain
          );
          expect(yield* index.planLimits).toEqual([native]);
        }).pipe(Effect.provide(withCli), Effect.provideService(Clock.Clock, clock));

        const keys = [{ key: planLimitKey(native) }];
        expect(storedKeys(dbPath)).toEqual({ limits: keys, history: keys, absences: [] });
      })
    ),
  15_000
);

test.skipIf(process.platform === "win32")(
  "switching off CodexBar drops live limits, history and absence markers",
  () =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const { withCli, dbPath, settings } = fixture(root);
        reply(root, "codexbar", [provider("claude", 25)]);
        yield* Effect.gen(function* () {
          const index = yield* UsageIndex;
          const sink = yield* PlanLimitSink;
          yield* sink.report(
            PlanLimit.make({
              ...native,
              observedAt: "2026-12-07T08:00:00Z",
              usedPercent: 11,
              source: "codexbar",
            })
          );
          yield* sink.report(native);

          const frames = yield* index
            .changes(() => true)
            .pipe(
              Stream.tap((item) =>
                Effect.sync(() => {
                  if (changed(item, 25)) settings.set("usage.codexbar", false);
                })
              ),
              Stream.takeUntil(
                (item) => UsageStreamItem.guards.PlanLimitRemoved(item) && item.kind === "weekly"
              ),
              Stream.runCollect
            );

          expect(reduced(frames)).toEqual([native]);
          expect(yield* index.planLimits).toEqual([native]);
          expect(yield* index.changes().pipe(Stream.runHead)).toMatchObject({
            value: { limit: native },
          });
        }).pipe(Effect.provide(withCli));

        const keys = [{ key: planLimitKey(native) }];
        expect(storedKeys(dbPath)).toEqual({ limits: keys, history: keys, absences: [] });
        using db = new Database(dbPath, { readonly: true });
        expect(db.query("SELECT used, source FROM plan_limit_history").all()).toEqual([
          { used: 12, source: "harness" },
        ]);
      })
    )
);

test("the first watch of a disabled Host drops persisted CodexBar data even without the executable", () =>
  run(
    Effect.gen(function* () {
      const root = yield* withSourcePath;
      const { withCli, dbPath, settings } = fixture(root);
      const cached = PlanLimit.make({ ...native, account: "old-account", source: "codexbar" });
      yield* Effect.flatMap(PlanLimitSink, (sink) =>
        Effect.andThen(sink.report(cached), sink.report(native))
      ).pipe(Effect.provide(withCli));
      settings.set("usage.codexbar", false);

      const first = yield* Effect.flatMap(UsageIndex, (index) =>
        Stream.runHead(index.changes())
      ).pipe(Effect.provide(withCli));

      expect(first).toMatchObject({ value: { limit: native } });
      const keys = [{ key: planLimitKey(native) }];
      expect(storedKeys(dbPath)).toEqual({ limits: keys, history: keys, absences: [] });
    })
  ));

test.skipIf(process.platform === "win32")(
  "turning CodexBar back on within the rate limit polls it at once",
  () =>
    run(
      Effect.gen(function* () {
        const root = yield* withSourcePath;
        const { withCli, settings } = fixture(root);
        const { clock } = yield* manualPollClock;
        let seen = 0;
        reply(root, "codexbar", [provider("claude", 25)]);

        const frames = yield* Effect.flatMap(UsageIndex, (index) =>
          index
            .changes(() => true)
            .pipe(
              Stream.tap((item) =>
                Effect.sync(() => {
                  if (changed(item, 25) && ++seen === 1) settings.set("usage.codexbar", false);

                  if (UsageStreamItem.guards.PlanLimitRemoved(item))
                    settings.set("usage.codexbar", true);
                })
              ),
              Stream.takeUntil(() => seen === 2),
              Stream.runCollect
            )
        ).pipe(Effect.provide(withCli), Effect.provideService(Clock.Clock, clock));

        expect(reduced(frames)).toEqual([
          expect.objectContaining({ provider: "claude", source: "codexbar", usedPercent: 25 }),
        ]);
      })
    )
);
