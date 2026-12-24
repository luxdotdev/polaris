/** The clock the session graph replays on (session.graph.slow.test.ts). */
import { Clock, Duration, Effect, type Latch } from "effect";
import { AT } from "./session.testing.ts";

/** A distinct duration lets the fixture control only Stop's grace, not the Engine's other clocks. */
export const INTERRUPT_GRACE = Duration.millis(271);

/** Keep timestamps at the model's wall time; only the Stop grace needs a controlled tick. */
export const replayClock = (live: Clock.Clock, grace: () => Latch.Latch): Clock.Clock => {
  const millis = Date.parse(AT);
  const nanos = BigInt(millis) * 1_000_000n;

  return {
    currentTimeMillisUnsafe: () => millis,
    currentTimeMillis: Effect.succeed(millis),
    currentTimeNanosUnsafe: () => nanos,
    currentTimeNanos: Effect.succeed(nanos),
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) =>
      Duration.toMillis(duration) === Duration.toMillis(INTERRUPT_GRACE)
        ? Effect.suspend(() => grace().await)
        : live.sleep(duration),
  };
};
