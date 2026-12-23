/** An Engine on a clock only the test moves, for the timers that end a quiet session. */
import { Clock, Duration, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import type { EventStore } from "../store/EventStore.ts";
import type { Engine } from "./Engine.ts";

type Env = Engine | EventStore;

/**
 * Runs `scenario` on a clock only the test moves. `sleeps` holds each sleep asked for in ms, and
 * `touched` counts the readings of the monotonic clock, which each Harness event ends with
 * while background work holds a session.
 */
export const onTestClock = <A, E>(
  layer: Layer.Layer<Env>,
  scenario: (time: {
    readonly adjust: TestClock.TestClock["adjust"];
    readonly sleeps: ReadonlyArray<number>;
    readonly touched: () => number;
  }) => Effect.Effect<A, E, Env>
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const clock = yield* TestClock.make({ warningDelay: "1 minute" });
        const sleeps: Array<number> = [];
        let touched = 0;

        const observed: Clock.Clock = {
          ...clock,
          monotonicTimeNanosUnsafe: () => {
            touched++;

            return clock.monotonicTimeNanosUnsafe();
          },
          sleep: (duration) =>
            Effect.suspend(() => {
              const asleep = clock.sleep(duration);
              sleeps.push(Duration.toMillis(duration));

              return asleep;
            }),
        };

        return yield* scenario({ adjust: clock.adjust, sleeps, touched: () => touched }).pipe(
          Effect.provide(layer.pipe(Layer.provide(Layer.succeed(Clock.Clock)(observed)))),
          Effect.provideService(Clock.Clock, observed)
        );
      })
    )
  );
