/** One run per key while in flight: a retried call that waits on the user joins the first. */
import { Deferred, Effect, Fiber } from "effect";

interface Flight<A, E> {
  readonly done: Deferred.Deferred<A, E>;
  fiber: Fiber.Fiber<A, E> | null;
  waiters: number;
}

export const singleFlight = <A, E>() => {
  const running = new Map<string, Flight<A, E>>();

  const start = (key: string, effect: Effect.Effect<A, E>): Flight<A, E> => {
    const flight: Flight<A, E> = { done: Deferred.makeUnsafe<A, E>(), fiber: null, waiters: 0 };
    running.set(key, flight);

    // Registered first: a run that settles synchronously inside `runFork` still leaves the map.
    flight.fiber = Effect.runFork(
      effect.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (running.get(key) === flight) running.delete(key);
          }).pipe(Effect.andThen(Deferred.done(flight.done, exit)))
        )
      )
    );

    return flight;
  };

  /** Runs `effect`, or joins the run under `key`; the last waiter to leave interrupts it. */
  return (key: string | null, effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    key === null
      ? effect
      : Effect.suspend(() => {
          const flight = running.get(key) ?? start(key, effect);
          flight.waiters += 1;

          return Deferred.await(flight.done).pipe(
            Effect.onInterrupt(() =>
              Effect.suspend(() => {
                flight.waiters -= 1;

                if (flight.waiters > 0) return Effect.void;

                if (running.get(key) === flight) running.delete(key);

                return flight.fiber === null ? Effect.void : Fiber.interrupt(flight.fiber);
              })
            )
          );
        });
};
