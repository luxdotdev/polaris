/** Calls that wait on the user, once per call id: a retry joins the open run or gets its settled answer. */
import { Deferred, Effect, Exit, Fiber } from "effect";

/** A run's answer, and whether it settles the call so a retry gets it. */
interface Answer {
  readonly value: unknown;
  readonly keep: boolean;
}

interface Flight {
  readonly done: Deferred.Deferred<Answer, unknown>;
  fiber: Fiber.Fiber<Answer, unknown> | null;
  waiters: number;
}

interface Settled {
  readonly value: unknown;
  readonly at: number;
}

/**
 * One per Daemon, inside its `Idempotency`. A run in flight is joined; a settled answer is kept
 * for `windowMs`, the newest `kept` of them; a failure or a transient answer is forgotten.
 */
export const callOutcomes = (
  now: () => number,
  windowMs: number,
  kept: number,
  onJoin?: () => void
) => {
  const running = new Map<string, Flight>();
  const settled = new Map<string, Settled>();

  const prune = (at: number) => {
    for (const [key, entry] of settled)
      if (at - entry.at > windowMs || settled.size > kept) settled.delete(key);
  };

  const start = (key: string, run: Effect.Effect<Answer, unknown>): Flight => {
    const flight: Flight = { done: Deferred.makeUnsafe(), fiber: null, waiters: 0 };
    running.set(key, flight);

    // Registered first: a run that settles synchronously inside `runFork` still leaves the map.
    flight.fiber = Effect.runFork(
      run.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (running.get(key) === flight) running.delete(key);

            if (Exit.isSuccess(exit) && exit.value.keep)
              settled.set(key, { value: exit.value.value, at: now() });
          }).pipe(Effect.andThen(Deferred.done(flight.done, exit)))
        )
      )
    );

    return flight;
  };

  /**
   * Runs `effect` under `key`, or joins the run already under it, or answers its settled value.
   * `keep` says which answers settle the call; the last waiter to leave interrupts the run.
   */
  const once = <A, E>(
    key: string,
    effect: Effect.Effect<A, E>,
    keep: (value: A) => boolean
  ): Effect.Effect<A, E> =>
    Effect.suspend(() => {
      prune(now());
      const known = settled.get(key);

      if (known !== undefined) {
        // SAFETY: a key is a call id, which hashes its tool, so it only ever holds that tool's A.
        const value = known.value as A;

        return Effect.succeed(value);
      }

      const open = running.get(key);

      const flight =
        open ??
        start(
          key,
          Effect.map(effect, (value): Answer => ({ value, keep: keep(value) }))
        );

      flight.waiters += 1;

      if (open !== undefined) onJoin?.();

      // SAFETY: the run under this key is this tool's `effect`, so it fails with E and answers A.
      const joined = Deferred.await(flight.done) as Effect.Effect<Answer, E>;

      return joined.pipe(
        // SAFETY: as above, the answer's value is this tool's A.
        Effect.map((answer) => answer.value as A),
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

  return { once };
};

export type CallOutcomes = ReturnType<typeof callOutcomes>;
