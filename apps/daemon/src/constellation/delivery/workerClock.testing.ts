import { Clock, Duration, Effect, Fiber, Layer, Option, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { AT } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationTimestamp } from "./time.ts";
import { newTurn } from "./turns.ts";
import { signal, WORKER, world } from "./testing.ts";

export const iso = (at: number) => new Date(at).toISOString();

export const T0 = Date.parse(AT) + 60_000;

export const turnAt = Effect.fnUntraced(function* (text: string, at: number, id?: string) {
  const record = (yield* (yield* EventStore).model).sessions.get(WORKER)!;

  return yield* signal(WORKER, {
    type: "turn.send",
    turn: newTurn(record.session, text, iso(at), id),
  });
});

export const workerClockWorld = (file?: string, canSteer = true) => {
  const scheduled = Effect.runSync(SubscriptionRef.make(new Map<number, Fiber.Fiber<void>>()));

  const w = world(file, {
    canSteer,
    wrapClock: (clock) => ({
      ...clock,
      sleep: Effect.fnUntraced(function* (duration) {
        const at = clock.currentTimeMillisUnsafe() + Duration.toMillis(duration);

        const fiber = yield* clock
          .sleep(duration)
          .pipe(Effect.forkChild({ startImmediately: true }));

        yield* SubscriptionRef.update(scheduled, (current) => new Map(current).set(at, fiber));
        yield* Fiber.join(fiber);
      }),
    }),
  });

  const timestamps = Layer.effect(
    ConstellationTimestamp,
    Effect.map(Clock.Clock, (clock) => () => iso(clock.currentTimeMillisUnsafe()))
  );

  const run: typeof w.run = (effect) => w.run(effect.pipe(Effect.provide(timestamps)));

  return {
    ...w,
    run,
    scheduledAt: (at: number) =>
      SubscriptionRef.changes(scheduled).pipe(
        Stream.map((wakes) => wakes.get(at)),
        Stream.filter((fiber) => fiber !== undefined),
        Stream.runHead,
        Effect.map(Option.getOrThrow)
      ),
  };
};

export const startClock = TestClock.setTime(T0 - 1);
