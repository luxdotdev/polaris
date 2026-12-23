import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { applyPlanLimitChange, PlanLimit, planLimitKey, UsageStreamItem } from "@polaris/protocol";
import { Clock, Effect, Layer, Stream } from "effect";
import { PlanLimitSink } from "../../services.ts";
import { lazyUsage } from "../../transport/lazyUsage.ts";
import { UsageIndex } from "../service.ts";
import { UsageSessions } from "../sessions.ts";
import { accountIdentity } from "./identity.ts";
import { EMAIL, fakeSource, manualPollClock, withSourcePath } from "./testing.ts";

const reset = "2026-12-11T00:00:00Z";

const observed = "2026-12-07T08:00:00Z";

const account = accountIdentity("claude", null, { accountEmail: EMAIL }).account;

const old = PlanLimit.make({
  provider: "claude",
  account,
  harness: "claude",
  source: "codexbar",
  kind: "five-hour",
  scope: null,
  windowMinutes: 300,
  usedPercent: 30,
  status: "ok",
  resetsAt: reset,
  observedAt: observed,
  plan: "Claude Max",
});

const weekly = (time: string, usedPercent: number) =>
  PlanLimit.make({
    ...old,
    kind: "weekly",
    windowMinutes: 10_080,
    observedAt: time,
    usedPercent,
  });

const seedHistory = Effect.fnUntraced(function* () {
  const sink = yield* PlanLimitSink;
  const hour = 3_600_000;
  const start = Date.parse(observed) - 24 * hour;
  const iso = (ms: number) => new Date(ms).toISOString();

  for (const window of [0, 6, 12]) {
    for (const elapsed of [1, 4]) {
      const at = iso(start + (window + elapsed) * hour);
      yield* sink.report(
        PlanLimit.make({
          ...old,
          observedAt: at,
          resetsAt: iso(start + (window + 5) * hour),
          usedPercent: elapsed * 10,
        })
      );
      yield* sink.report(weekly(at, window + elapsed));
    }
  }

  yield* sink.report(old);
  yield* sink.report(weekly(observed, 20));
});

interface Primary {
  readonly usedPercent: number;
  readonly windowMinutes?: number | null;
  readonly resetsAt?: string;
  readonly isSyntheticPlaceholder?: boolean;
}

const ultra = (loginMethod: string, primary: Primary) => [
  {
    provider: "claude",
    source: "oauth",
    usage: {
      identity: { accountEmail: EMAIL, providerID: "claude" },
      loginMethod,
      updatedAt: "2026-12-07T09:00:00Z",
      primary,
      secondary: { usedPercent: 21, windowMinutes: 10_080, resetsAt: reset },
    },
  },
];

const ultraPrimaries: ReadonlyArray<[string, string, Primary]> = [
  [
    "Claude Max 20x",
    "synthetic primary",
    { usedPercent: 0, windowMinutes: 300, isSyntheticPlaceholder: true },
  ],
  ["Claude Max 20x", "null duration", { usedPercent: 31, windowMinutes: null, resetsAt: reset }],
  ["Claude Max 20x", "missing duration", { usedPercent: 31, resetsAt: reset }],
  ["ultra", "null duration", { usedPercent: 31, windowMinutes: null, resetsAt: reset }],
  ["ultra", "missing duration", { usedPercent: 31, resetsAt: reset }],
];

const sessions = Layer.succeed(UsageSessions, {
  history: Effect.succeed([]),
  current: Effect.succeed([]),
  activity: Stream.empty,
});

const isUltraWeekly = (frame: UsageStreamItem) =>
  UsageStreamItem.guards.PlanLimitChanged(frame) &&
  frame.limit.plan === "ultra" &&
  frame.limit.kind === "weekly";

const maxReading = (updatedAt: string, usedPercent: number, windowMinutes: number | null) => [
  {
    provider: "claude",
    usage: {
      identity: { accountEmail: EMAIL },
      loginMethod: "Claude Max",
      updatedAt,
      primary: { resetsAt: reset, usedPercent, windowMinutes },
    },
  },
];

test.skipIf(process.platform === "win32")(
  "a fresh Claude Max primary with unknown duration preserves the prior five-hour row and history",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* withSourcePath;
          const dbPath = join(root, "usage.sqlite");
          const options = { dbPath, env: { HOME: root, CODEX_HOME: root } };

          const layer = lazyUsage(options, {
            searchPath: root,
            codexBarSetting: Effect.succeed(null),
          }).pipe(Layer.provide(sessions));

          const write = (reading: ReturnType<typeof maxReading>) =>
            fakeSource(
              root,
              "codexbar",
              `process.stdout.write(${JSON.stringify(JSON.stringify(reading))});`
            );

          write(maxReading(observed, 30, 300));

          const { clock, advance } = yield* manualPollClock;

          const frames = yield* Effect.gen(function* () {
            const index = yield* UsageIndex;

            const readThrough = (usedPercent: number) =>
              index
                .changes(() => true)
                .pipe(
                  Stream.takeUntil(
                    (frame) =>
                      UsageStreamItem.guards.PlanLimitChanged(frame) &&
                      frame.limit.usedPercent === usedPercent
                  ),
                  Stream.runCollect
                );

            yield* readThrough(30);
            write(maxReading("2026-12-07T09:00:00Z", 31, null));
            advance(60_000);

            return yield* readThrough(31);
          }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, clock));

          expect(frames.some(UsageStreamItem.guards.PlanLimitRemoved)).toBe(false);
          using db = new Database(dbPath, { readonly: true });
          const key = planLimitKey(old);

          expect(db.query("SELECT key FROM plan_limits WHERE key = ?").get(key)).toEqual({ key });
          expect(db.query("SELECT used FROM plan_limit_history WHERE key = ?").all(key)).toEqual([
            { used: 30 },
          ]);
        })
      )
    )
);

test.skipIf(process.platform === "win32").each(ultraPrimaries)(
  "%s with %s removes only that account's stale five-hour window and history",
  (loginMethod, _description, primary) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* withSourcePath;
          const dbPath = join(root, "usage.sqlite");
          const options = { dbPath, env: { HOME: root, CODEX_HOME: root } };
          const other = PlanLimit.make({ ...old, account: "other-account", source: "harness" });
          const cached = lazyUsage(options).pipe(Layer.provide(sessions));
          fakeSource(
            root,
            "codexbar",
            `process.stdout.write(${JSON.stringify(JSON.stringify(ultra(loginMethod, primary)))});`
          );
          yield* Effect.gen(function* () {
            const sink = yield* PlanLimitSink;
            yield* seedHistory();
            yield* sink.report(other);
          }).pipe(Effect.provide(cached));

          const frames = yield* Effect.flatMap(UsageIndex, (index) =>
            index.changes(() => true).pipe(Stream.takeUntil(isUltraWeekly), Stream.runCollect)
          ).pipe(
            Effect.provide(
              lazyUsage(options, {
                searchPath: root,
                codexBarSetting: Effect.succeed(null),
              }).pipe(Layer.provide(sessions))
            )
          );

          expect(frames.find(UsageStreamItem.guards.PlanLimitRemoved)).toEqual(
            UsageStreamItem.cases.PlanLimitRemoved.make({
              provider: "claude",
              account,
              kind: "five-hour",
            })
          );

          const priorWeekly = frames.find(
            (frame) =>
              UsageStreamItem.guards.PlanLimitChanged(frame) &&
              frame.limit.kind === "weekly" &&
              frame.limit.plan === old.plan
          );

          expect(priorWeekly).toMatchObject({ limit: { weeklyPerSession: 10 } });

          const reduced = frames
            .filter((frame) => !UsageStreamItem.guards.UsageChanged(frame))
            .reduce<ReadonlyArray<PlanLimit>>(applyPlanLimitChange, []);

          expect(reduced).toEqual([
            other,
            expect.objectContaining({
              kind: "weekly",
              account,
              plan: "ultra",
              usedPercent: 21,
              weeklyPerSession: null,
            }),
          ]);

          const replay = yield* Effect.gen(function* () {
            const sink = yield* PlanLimitSink;
            yield* sink.report(old);
            const index = yield* UsageIndex;

            return yield* index.changes().pipe(
              Stream.filter((frame) => !UsageStreamItem.guards.PlanEvidenceChanged(frame)),
              Stream.runHead
            );
          }).pipe(Effect.provide(cached));

          expect(replay).toMatchObject({
            value: UsageStreamItem.cases.PlanLimitRemoved.make({
              provider: "claude",
              account,
              kind: "five-hour",
            }),
          });

          using db = new Database(dbPath, { readonly: true });

          const keys = [planLimitKey(other), planLimitKey({ ...old, kind: "weekly" })]
            .toSorted()
            .map((key) => ({ key }));

          expect(db.query("SELECT key FROM plan_limits ORDER BY key").all()).toEqual(keys);
          expect(
            db.query("SELECT DISTINCT key FROM plan_limit_history ORDER BY key").all()
          ).toEqual(keys);
        })
      )
    )
);
