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
import { Duration, Effect } from "effect";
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

/** Lets the timer's forked fibers run on the live scheduler. */
const yieldLive = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 20)));

// V-325: a pass that failed re-armed at once on the same past due time, an unthrottled loop.
test("a failed pass waits out the backoff before the timer passes again", async () => {
  let passes = 0;

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const clock = yield* TestClock.make();
        yield* clock.setTime(Date.parse("2026-12-10T15:00:05Z"));

        const timer = yield* sleepingTimer({
          clock,
          earliest: Effect.succeed([due]),
          busy: new Set(),
          pass: Effect.suspend(() => {
            passes++;

            return Effect.die(new RangeError("outside of supported range"));
          }),
        });

        yield* timer.arm;
        yield* clock.adjust(Duration.millis(0));
        yield* yieldLive;
        expect(passes).toBe(1);

        yield* clock.adjust(Duration.millis(Duration.toMillis(FAILED_PASS_BACKOFF) - 1));
        yield* yieldLive;
        expect(passes).toBe(1);

        yield* clock.adjust(Duration.millis(1));
        yield* yieldLive;
        yield* clock.adjust(Duration.millis(0));
        yield* yieldLive;
        expect(passes).toBe(2);
      })
    )
  );
});
