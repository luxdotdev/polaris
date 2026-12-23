import type { SessionId } from "@polaris/protocol";
import { Effect, Fiber, Queue, Stream } from "effect";
import { EventStore } from "../../store/EventStore.ts";

/** Observe the real wait after its recheck, retaining the sequence from before subscription. */
export const observeSessionWaits = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  sessionId: SessionId,
  kind: "startup" | "input"
) {
  const waits = yield* Queue.unbounded<number>();

  return {
    store: EventStore.of({
      ...store,
      subscribe: (options) =>
        options?.sessionId === sessionId &&
        (options.includeConstellation === true) === (kind === "input")
          ? Effect.gen(function* () {
              const { sequence } = yield* store.model;
              const stream = yield* store.subscribe(options);

              return stream.pipe(Stream.onStart(Queue.offer(waits, sequence)));
            })
          : store.subscribe(options),
    }),
    after: (sequence = 0) =>
      Queue.take(waits).pipe(Effect.repeat({ until: (cut) => cut >= sequence }), Effect.asVoid),
  };
});

export const awaitSessionWait = <A, E>(waiting: Effect.Effect<void>, job: Fiber.Fiber<A, E>) =>
  Effect.raceFirst(
    waiting,
    Fiber.join(job).pipe(Effect.andThen(Effect.die("Session operation completed before waiting")))
  );
