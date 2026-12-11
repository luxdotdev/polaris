/**
 * The scheduler's one timer (ADR 0145): a fiber sleeping until the earliest next firing, or
 * none when nothing is due. A sleep is capped so a Host that slept is noticed soon after it
 * wakes: a process's timers can stop while the machine sleeps, and the wall clock does not.
 */
import type { Schedule } from "@polaris/protocol";
import { type Clock, Duration, Effect, Fiber, Semaphore } from "effect";
import { earliestDue } from "./due.ts";

/** The longest one sleep lasts before the timer reads the wall clock again. */
export const MAX_SLEEP = Duration.minutes(10);

/** How long the timer waits after a pass that failed, so a failure never spins it. */
export const FAILED_PASS_BACKOFF = Duration.seconds(30);

interface Armed {
  readonly at: number;
  fiber?: Fiber.Fiber<void>;
}

export interface TimerOptions {
  readonly clock: Clock.Clock;
  /** The Schedules as folded now. */
  readonly earliest: Effect.Effect<Iterable<Schedule>>;
  /** Schedules firing now, which the timer leaves to their firing. */
  readonly busy: ReadonlySet<string>;
  /** Fires or skips everything due; the timer re-arms after it. */
  readonly pass: Effect.Effect<void>;
}

export const sleepingTimer = Effect.fnUntraced(function* (options: TimerOptions) {
  const { clock } = options;
  const lock = yield* Semaphore.make(1);
  const context = yield* Effect.context<never>();
  const scope = yield* Effect.scope;
  let armed: Armed | undefined;
  let passing = false;

  const claim = (timer: Armed) =>
    lock.withPermit(
      Effect.sync(() => {
        if (armed !== timer) return false;
        armed = undefined;
        passing = true;

        return true;
      })
    );

  /** Re-derives the timer: nothing changes when the earliest due time is the one armed. */
  const arm: Effect.Effect<void> = lock.withPermit(
    Effect.gen(function* () {
      if (passing) return;
      const due = earliestDue(yield* options.earliest, options.busy);

      if (armed?.at === due) return;

      if (armed?.fiber !== undefined)
        yield* Effect.forkIn(Fiber.interrupt(armed.fiber), scope, { startImmediately: true });
      armed = undefined;

      if (due === null) return;

      const timer: Armed = { at: due };
      armed = timer;

      // The wait is read when the fiber runs, so the time before it starts is not slept twice.
      const sleep = Effect.flatMap(clock.currentTimeMillis, (now) =>
        clock.sleep(Duration.millis(Math.min(Math.max(0, due - now), Duration.toMillis(MAX_SLEEP))))
      );

      timer.fiber = yield* sleep.pipe(
        Effect.andThen(claim(timer)),
        Effect.flatMap((mine) =>
          mine
            ? options.pass.pipe(
                Effect.as(true),
                Effect.catchCause((cause) =>
                  Effect.as(Effect.logWarning("a Schedule firing failed", cause), false)
                ),
                // Still passing while it backs off, so no wake re-arms it early.
                Effect.flatMap((ok) => (ok ? Effect.void : clock.sleep(FAILED_PASS_BACKOFF))),
                Effect.ensuring(Effect.sync(() => (passing = false))),
                Effect.andThen(arm)
              )
            : Effect.void
        ),
        Effect.provideContext(context),
        Effect.forkIn(scope)
      );
    })
  );

  return {
    arm,
    /** The time the timer sleeps until; null when none is armed (for tests). */
    armedAt: Effect.sync(() => armed?.at ?? null),
  };
});
