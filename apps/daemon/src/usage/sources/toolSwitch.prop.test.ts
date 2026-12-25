import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { toolSwitch } from "./settings.ts";

const TOOL_MS = 10;

const action = gen.oneOf(gen.constantFrom("poll", "off", "on"), gen.int({ min: 1, max: 25 }));

propTest(
  "no tool runs once the setting is off, its readings go before the next one, and on runs again",
  { timeout: 60_000 },
  property(gen.array(action, { maxLength: 30 }), (actions) =>
    Effect.runPromise(
      Effect.gen(function* () {
        let on = true;
        let running = 0;
        let kept = false;
        let changed: (on: boolean) => void = () => undefined;

        const { whileOn } = yield* toolSwitch(
          {
            enabled: Effect.sync(() => on),
            subscribe: (listener) => {
              changed = listener;

              return () => undefined;
            },
          },
          () => undefined
        );

        const tool = Effect.acquireUseRelease(
          Effect.sync(() => void running++),
          () =>
            Effect.andThen(
              Effect.sleep(TOOL_MS),
              Effect.sync(() => void (kept = true))
            ),
          () => Effect.sync(() => void running--)
        );

        const pass = whileOn(
          tool,
          Effect.sync(() => void (kept = false))
        );

        const turn = (next: boolean) => {
          if (next === on) return;
          on = next;
          changed(next);
        };

        // One pass at a time, as the sources run them.
        let last: Fiber.Fiber<void> | undefined;

        for (const next of actions) {
          if (next === "poll") {
            if (last?.pollUnsafe() === undefined && last !== undefined) continue;
            last = yield* Effect.forkScoped(pass);
          } else if (next === "off" || next === "on") turn(next === "on");
          else yield* TestClock.adjust(next);
          yield* TestClock.adjust(0);

          if (!on) expect(running).toBe(0);
        }

        yield* TestClock.adjust(TOOL_MS);
        turn(false);
        yield* pass;
        expect([running, kept]).toEqual([0, false]);

        turn(true);
        const again = yield* Effect.forkScoped(pass);
        yield* TestClock.adjust(TOOL_MS);
        yield* Fiber.join(again);
        expect([running, kept]).toEqual([0, true]);
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
    )
  )
);
