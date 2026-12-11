import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS as DEFAULTS,
  PRODUCT_TELEMETRY_SETTING_KEY,
} from "@polaris/protocol";
import { Clock, Deferred, Duration, Effect, Layer } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { hostSettings } from "../../settings/index.ts";
import { DaemonDiagnostics } from "../diagnostics/lazy.ts";
import { DaemonTelemetry, daemonTelemetryWithDiagnostics, DaemonTelemetrySource } from "./index.ts";

test.each([false, true])(
  "combined telemetry cancels its hourly sleep on opt-out (blocked crash cleanup: %s)",
  (blockedCleanup) => {
    const dir = tempDir();
    const sleeps: Array<number> = [];
    const collected: Array<number> = [];
    const settingsPath = join(dir, "host-settings.json");
    const settings = hostSettings(settingsPath);

    const disabled = {
      ...DEFAULTS,
      explicit: true,
      usageMetrics: false,
      crashReports: false,
      cpuProfiles: false,
    };

    settings.set(PRODUCT_TELEMETRY_SETTING_KEY, disabled);

    const source = Layer.succeed(DaemonTelemetrySource)({
      collect: (now) =>
        Effect.sync(() => {
          collected.push(now);

          return [];
        }),
    });

    const layer = daemonTelemetryWithDiagnostics(
      {
        queuePath: join(dir, "reports.json"),
        settingsPath,
        env: {},
        build: { channel: "stable", isDevelopment: false },
        version: "invalid-version-for-this-empty-fixture",
        jitterMs: 13_000,
      },
      { processTarget: new EventEmitter() }
    ).pipe(Layer.provide(source));

    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const release = yield* Deferred.make<void>();
          const repeated = yield* Deferred.make<void>();
          const canceled = yield* Deferred.make<void>();
          let now = Date.parse("2026-12-01T12:05:00Z");

          const nanos = () => BigInt(now) * 1_000_000n;

          const clock: Clock.Clock = {
            currentTimeMillisUnsafe: () => now,
            currentTimeMillis: Effect.sync(() => now),
            currentTimeNanosUnsafe: nanos,
            currentTimeNanos: Effect.sync(nanos),
            monotonicTimeNanosUnsafe: nanos,
            monotonicTimeNanos: Effect.sync(nanos),
            sleep: (duration) => {
              const delay = Duration.toMillis(duration);
              sleeps.push(delay);

              return sleeps.length === 1
                ? Deferred.await(release).pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        now += delay;
                      })
                    )
                  )
                : Deferred.succeed(repeated, undefined).pipe(
                    Effect.andThen(Effect.never),
                    Effect.onInterrupt(() => Deferred.succeed(canceled, undefined))
                  );
            },
          };

          yield* Effect.gen(function* () {
            yield* DaemonTelemetry;
            yield* DaemonDiagnostics;
            yield* Effect.yieldNow;
            expect(sleeps).toEqual([]);
            settings.set(PRODUCT_TELEMETRY_SETTING_KEY, {
              ...DEFAULTS,
              noticeDismissedAt: "2026-12-01T12:00:00Z",
            });
            expect(sleeps).toEqual([3_313_000]);
            expect(collected).toEqual([]);
            yield* Deferred.succeed(release, undefined);
            yield* Deferred.await(repeated);
            expect(sleeps).toEqual([3_313_000, 3_600_000]);
            expect(collected).toEqual([Date.parse("2026-12-01T13:00:13Z")]);

            if (blockedCleanup) mkdirSync(join(dir, "crashes.json"));
            settings.set(PRODUCT_TELEMETRY_SETTING_KEY, disabled);
            expect((yield* DaemonTelemetry.use((sender) => sender.status)).state).toBe("off");
            yield* Deferred.await(canceled);
            yield* Effect.yieldNow;
            expect(sleeps).toEqual([3_313_000, 3_600_000]);
          }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, clock));
        })
      )
    );
  }
);
