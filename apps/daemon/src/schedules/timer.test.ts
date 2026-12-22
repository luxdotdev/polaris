import { expect, test } from "bun:test";
import {
  Schedule,
  ScheduleAuthority,
  ScheduleId,
  ScheduleRule,
  ScheduleShortId,
  ScheduleTarget,
  SessionId,
  Starter,
  WorkspaceId,
} from "@polaris/protocol";
import { Duration, Effect, Latch, Queue } from "effect";
import { TestClock } from "effect/testing";
import { FAILED_PASS_BACKOFF, sleepingTimer } from "./timer.ts";

const due = new Schedule({
  id: ScheduleId.make("due"),
  shortId: ScheduleShortId.make("s1"),
  workspaceId: WorkspaceId.make("w"),
  message: "Check the deploy",
  rule: ScheduleRule.cases.Once.make({ at: "2026-12-10T15:00:00.000Z" }),
  zone: "UTC",
  graceSeconds: null,
  endsAt: null,
  target: ScheduleTarget.cases.OwnSession.make({ sessionId: SessionId.make("maker") }),
  creator: Starter.cases.User.make({}),
  chain: [],
  authority: ScheduleAuthority.cases.User.make({}),
  state: "active",
  pauseReason: null,
  nextFiringAt: "2026-12-10T15:00:00.000Z",
  lastFiring: null,
  consecutiveFailures: 0,
  createdAt: "2026-12-10T14:00:00.000Z",
});

// V-325: a pass that failed re-armed at once on the same past due time, an unthrottled loop.
test("a failed pass waits out the backoff before the timer passes again", async () => {
  let passes = 0;

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const clock = yield* TestClock.make();
        yield* clock.setTime(Date.parse("2026-12-10T15:00:05Z"));
        const sleeps = yield* Queue.unbounded<number>();
        const retried = yield* Latch.make(false);

        const observedClock = {
          ...clock,
          sleep: (duration: Duration.Duration) =>
            Effect.gen(function* () {
              const ms = Duration.toMillis(duration);
              const deadline = clock.currentTimeMillisUnsafe() + ms;
              yield* Queue.offer(sleeps, ms);
              yield* clock.sleep(
                Duration.millis(Math.max(0, deadline - clock.currentTimeMillisUnsafe()))
              );
            }),
        };

        const timer = yield* sleepingTimer({
          clock: observedClock,
          earliest: Effect.succeed([due]),
          busy: new Set(),
          pass: Effect.suspend(() => {
            passes++;
            const fail = Effect.die(new RangeError("outside of supported range"));

            return passes === 2 ? retried.open.pipe(Effect.andThen(fail)) : fail;
          }),
        });

        yield* timer.arm;
        expect(yield* Queue.take(sleeps)).toBe(0);
        const backoff = yield* Queue.take(sleeps);
        expect(backoff).toBe(Duration.toMillis(FAILED_PASS_BACKOFF));
        expect(passes).toBe(1);

        yield* clock.adjust(Duration.millis(backoff - 1));
        expect(passes).toBe(1);
        yield* clock.adjust(Duration.millis(1));
        yield* retried.await;
        expect(passes).toBe(2);
      })
    )
  );
});
