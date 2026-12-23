import { expect, test } from "bun:test";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import sample from "../limits/fixtures/muse-usage.json";
import { museLimitReader } from "./museLimits.ts";

const quotaError =
  "API error 429: Subscription quota exhausted. Your usage window resets at 2026-12-09T20:57:29Z";

const reader = Effect.fnUntraced(function* () {
  const starts: Array<string> = [];

  const limits = museLimitReader({ report: () => {} }, yield* Effect.scope, (path) =>
    Effect.sync(() => {
      starts.push(path);

      return { exitCode: 0, stdout: JSON.stringify(sample), stderr: "" };
    })
  );

  return { limits, starts };
});

test("Muse starts a quota refresh at 60 seconds but not at 59.999 seconds", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { limits, starts } = yield* reader();
        yield* limits.open("session-a");
        yield* limits.afterTurn("first-denial", quotaError);
        expect(starts).toEqual(["session-a", "first-denial"]);

        yield* TestClock.adjust(59_999);
        yield* limits.afterTurn("too-early", quotaError);
        expect(starts).toEqual(["session-a", "first-denial"]);

        yield* TestClock.adjust(1);
        yield* limits.afterTurn("generic-429", "API error 429: Too many requests");
        expect(starts).toEqual(["session-a", "first-denial"]);
        yield* limits.afterTurn("cooldown-ended", "api error 429:\nSUBSCRIPTION QUOTA EXHAUSTED");
        expect(starts).toEqual(["session-a", "first-denial", "cooldown-ended"]);
      }).pipe(Effect.provide(TestClock.layer()))
    )
  ));

test("a normal Muse Turn refreshes limits when the previous read is five minutes old", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { limits, starts } = yield* reader();
        yield* limits.open("session");
        yield* TestClock.adjust(299_999);
        yield* limits.afterTurn("fresh", null);
        expect(starts).toEqual(["session"]);

        yield* TestClock.adjust(1);
        yield* limits.afterTurn("stale", null);
        expect(starts).toEqual(["session", "stale"]);
      }).pipe(Effect.provide(TestClock.layer()))
    )
  ));

test("a genuine 429 Subscription quota exhausted error starts a refresh", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { limits, starts } = yield* reader();
        yield* limits.open("session");
        yield* limits.afterTurn(
          "genuine",
          "API error 429: retry later. Subscription quota exhausted"
        );
        expect(starts).toEqual(["session", "genuine"]);
      }).pipe(Effect.provide(TestClock.layer()))
    )
  ));
