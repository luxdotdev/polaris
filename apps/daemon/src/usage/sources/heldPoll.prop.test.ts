import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Effect, Exit, Match, Scope } from "effect";
import { TestClock } from "effect/testing";
import { heldPoll } from "./heldPoll.ts";

const EVERY_MIN = 5;

const action = gen.oneOf(
  gen.constantFrom(
    "hold",
    "hold without access",
    "release",
    "signed out",
    "answered",
    "turn off",
    "turn on"
  ),
  gen.int({ min: 1, max: 90 })
);

propTest(
  "a held poll asks at once and on time, backs off while signed out, and never asks unheld or turned off",
  { timeout: 60_000 },
  property(gen.array(action, { maxLength: 25 }), (actions) =>
    Effect.runPromise(
      Effect.gen(function* () {
        let requests = 0;
        const poll = yield* heldPoll(EVERY_MIN * 60_000, () => void requests++);
        const holders: Array<{ readonly wanted: boolean; readonly scope: Scope.Closeable }> = [];
        let on = true;
        let signedOut = false;
        let quietMinutes = 0;

        const hold = Effect.fnUntraced(function* (wanted: boolean) {
          const before = requests;
          const scope = yield* Scope.make();
          yield* Scope.provide(
            poll.hold(() => wanted),
            scope
          );
          holders.push({ wanted, scope });
          signedOut = false;
          quietMinutes = 0;
          expect(requests).toBe(before + (on ? 1 : 0));
        });

        // Between a poll's request and its answer too: the answers below may come after a turn.
        const turn = (next: boolean) =>
          Effect.sync(() => {
            const before = requests;
            const asks = next && !on && holders.some((holder) => holder.wanted);
            poll.turn(next);

            if (next !== on) {
              signedOut = false;
              quietMinutes = 0;
            }

            on = next;
            expect(requests).toBe(before + (asks ? 1 : 0));
          });

        for (const next of actions) {
          yield* Match.value(next).pipe(
            Match.when("hold", () => hold(true)),
            Match.when("hold without access", () => hold(false)),
            Match.when("release", () =>
              Effect.suspend(() => {
                const holder = holders.shift();

                return holder === undefined ? Effect.void : Scope.close(holder.scope, Exit.void);
              })
            ),
            Match.when("turn off", () => turn(false)),
            Match.when("turn on", () => turn(true)),
            Match.when("signed out", () => {
              signedOut = true;
              quietMinutes = 2 * EVERY_MIN;

              return poll.signedOut;
            }),
            Match.when("answered", () =>
              Effect.sync(() => {
                signedOut = false;
                quietMinutes = 0;
                poll.answered();
              })
            ),
            Match.orElse((minutes) =>
              Effect.gen(function* () {
                const before = requests;
                yield* TestClock.adjust(minutes * 60_000);
                const asked = requests - before;
                const wanted = on && holders.some((holder) => holder.wanted);

                expect(asked).toBeLessThanOrEqual(wanted ? Math.ceil(minutes / EVERY_MIN) : 0);

                if (minutes < quietMinutes) expect(asked).toBe(0);
                quietMinutes = Math.max(0, quietMinutes - minutes);

                if (wanted && !signedOut)
                  expect(asked).toBeGreaterThanOrEqual(Math.floor(minutes / EVERY_MIN) - 1);
              })
            )
          );
        }
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
    )
  )
);
