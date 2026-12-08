import { Clock, Duration, Effect } from "effect";
import type { Scenario } from "./fakeAgent.ts";

type Prompt = NonNullable<Scenario["prompts"]>[number];

export const modelError = { code: -32603, message: "ModelError" };

export const fxProviderFailure: Prompt = {
  error: modelError,
  steps: [
    {
      fxModelCall: {
        purpose: "turn",
        outcome: "completed",
        provider: "codex",
        model: "gpt-6.2-sol",
        finish: "provider_error",
        failure: null,
        retry_after_s: null,
      },
    },
  ],
};

export const retryClock = (onSleep: (millis: number) => Effect.Effect<void> | undefined) =>
  Effect.map(Clock.Clock, (clock): Clock.Clock => ({
    currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
    currentTimeMillis: clock.currentTimeMillis,
    currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
    currentTimeNanos: clock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: clock.monotonicTimeNanos,
    sleep: (duration) => onSleep(Duration.toMillis(duration)) ?? clock.sleep(duration),
  }));
