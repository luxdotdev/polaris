import type { SessionId, TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import type { FakeDriver } from "../engine/testing.ts";
import type { TurnInput } from "../harness/HarnessDriver.ts";

/** Observe actual submissions, independently of the earlier TurnStarted commit. */
export const observeSends = (fake: FakeDriver) => {
  const listeners = new Set<(sessionId: SessionId, input: TurnInput) => void>();

  const driver = {
    ...fake.driver,
    open: (options: Parameters<FakeDriver["driver"]["open"]>[0]) =>
      fake.driver.open(options).pipe(
        Effect.map((session) => ({
          ...session,
          sendTurn: (input: TurnInput) =>
            session.sendTurn(input).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  for (const listener of listeners) listener(options.sessionId, input);
                })
              )
            ),
        }))
      ),
  };

  const submitted = (sessionId: SessionId, turnId: TurnId) =>
    Effect.callback<TurnInput>((resume) => {
      const prior = fake.latest(sessionId)?.turns.find((turn) => turn.turnId === turnId);

      if (prior !== undefined) return resume(Effect.succeed(prior));

      const receive = (id: SessionId, input: TurnInput) => {
        if (id !== sessionId || input.turnId !== turnId) return;
        listeners.delete(receive);
        resume(Effect.succeed(input));
      };

      listeners.add(receive);

      return Effect.sync(() => void listeners.delete(receive));
    });

  return { ...fake, driver, submitted };
};

export type ScheduleDriver = ReturnType<typeof observeSends>;
