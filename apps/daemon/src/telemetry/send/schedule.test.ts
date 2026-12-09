import { expect, test } from "bun:test";
import { join } from "node:path";
import { Clock, Deferred, Duration, Effect, Layer } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { DaemonTelemetry, daemonTelemetryLayer, DaemonTelemetrySource } from "./index.ts";

test("the sender starts at the jittered hour, then arms only one hourly sleep", () => {
  const dir = tempDir();
  const sleeps: Array<number> = [];
  const collected: Array<number> = [];

  const source = Layer.succeed(DaemonTelemetrySource)({
    collect: (now) =>
      Effect.sync(() => {
        collected.push(now);

        return [];
      }),
  });

  const layer = daemonTelemetryLayer({
    queuePath: join(dir, "reports.json"),
    settingsPath: join(dir, "host-settings.json"),
    env: {},
    build: { channel: "stable", isDevelopment: false },
    version: "invalid-version-for-this-empty-fixture",
    jitterMs: 13_000,
  }).pipe(Layer.provide(source));

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const release = yield* Deferred.make<void>();
        const repeated = yield* Deferred.make<void>();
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
              : Deferred.succeed(repeated, undefined).pipe(Effect.andThen(Effect.never));
          },
        };

        yield* Effect.gen(function* () {
          yield* DaemonTelemetry;
          expect(collected).toEqual([]);
          yield* Deferred.succeed(release, undefined);
          yield* Deferred.await(repeated);
          expect(sleeps).toEqual([3_313_000, 3_600_000]);
          expect(collected).toEqual([Date.parse("2026-12-01T13:00:13Z")]);
        }).pipe(Effect.provide(layer), Effect.provideService(Clock.Clock, clock));
      })
    )
  );
});
