import { Effect } from "effect";
import { TestClock } from "effect/testing";
import sample from "../limits/fixtures/muse-usage.json";
import { museLimitReader } from "./museLimits.ts";

const starts: Array<string> = [];

await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const limits = museLimitReader({ report: () => {} }, yield* Effect.scope, (path) =>
        Effect.sync(() => {
          starts.push(path);

          return { exitCode: 0, stdout: JSON.stringify(sample), stderr: "" };
        })
      );

      yield* limits.open("session");
      const unit = "API error 429 ";
      const diagnostic = unit.repeat(Math.ceil((1024 * 1024) / unit.length));
      yield* limits.afterTurn("not-quota", diagnostic);
    }).pipe(Effect.provide(TestClock.layer()))
  )
);

if (starts.length !== 1 || starts[0] !== "session")
  throw new Error(`unexpected refresh starts: ${JSON.stringify(starts)}`);
