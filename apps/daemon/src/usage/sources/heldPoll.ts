import { Clock, Effect, Latch } from "effect";

/** The longest a signed-out tool is left alone while something holds its poll. */
const MAX_BACKOFF_MS = 60 * 60_000;

/**
 * Requests a poll at once for each new holder, then every `everyMs` while one that still wants it
 * holds on. With no holder, or turned off, nothing is requested and no timer is armed after the
 * one in flight.
 */
export const heldPoll = Effect.fnUntraced(function* (everyMs: number, request: () => void) {
  const holders = new Set<{ readonly wanted: () => boolean }>();
  const running = Latch.makeUnsafe(false);
  let on = true;
  let backoffMs = 0;
  let quietUntil = 0;

  const isWanted = () => [...holders].some(({ wanted }) => wanted());

  const sync = () => {
    if (on && holders.size > 0) running.openUnsafe();
    else running.closeUnsafe();
  };

  const tick = Effect.gen(function* () {
    yield* running.await;
    yield* Effect.sleep(everyMs);
    const now = yield* Clock.currentTimeMillis;

    if (on && now >= quietUntil && isWanted()) request();
  });

  yield* Effect.forkScoped(Effect.forever(tick));

  const answered = () => {
    backoffMs = 0;
    quietUntil = 0;
  };

  const hold = (wanted: () => boolean = () => true) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const holder = { wanted };
        holders.add(holder);
        sync();
        answered();

        if (on) request();

        return holder;
      }),
      (holder) =>
        Effect.sync(() => {
          holders.delete(holder);
          sync();
        })
    ).pipe(Effect.asVoid);

  return {
    hold,
    answered,
    /** Turned back on, it asks at once if anything still holds it. */
    turn: (next: boolean) => {
      if (next === on) return;
      on = next;
      sync();
      answered();

      if (on && isWanted()) request();
    },
    /** Signed out: the timer waits twice as long after each such answer, until a new holder. */
    signedOut: Effect.map(Clock.currentTimeMillis, (now) => {
      backoffMs = Math.min(MAX_BACKOFF_MS, Math.max(everyMs, backoffMs) * 2);
      quietUntil = now + backoffMs;
    }),
  };
});
