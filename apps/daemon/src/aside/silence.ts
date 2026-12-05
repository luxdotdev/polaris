/**
 * The silence deadline of one Aside answer (ADR 0125): a Harness process that sends nothing
 * for this long is taken for stuck, well before the answer's whole timeout.
 */
import { Clock, Duration, Effect } from "effect";

export interface Silence {
  /** A sign of life from the runner: the deadline starts again. */
  readonly alive: Effect.Effect<void>;
  /** Completes once nothing has arrived for the whole limit; never before. */
  readonly expired: Effect.Effect<void>;
}

/** One sleeping fiber per answer; a sign of life costs one clock read, no timer of its own. */
export const silenceDeadline = Effect.fn("aside.silence")(function* (limit: Duration.Input) {
  const ms = Duration.toMillis(limit);
  let last = yield* Clock.currentTimeMillis;

  const expired: Effect.Effect<void> = Effect.flatMap(Clock.currentTimeMillis, (now) =>
    now - last >= ms
      ? Effect.void
      : Effect.sleep(Duration.millis(last + ms - now)).pipe(Effect.andThen(expired))
  );

  const alive = Effect.map(Clock.currentTimeMillis, (now) => {
    last = now;
  });

  return { alive, expired } satisfies Silence;
});
