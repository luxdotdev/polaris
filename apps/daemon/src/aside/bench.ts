import { Effect, Schema } from "effect";
import { HarnessError } from "../harness/HarnessDriver.ts";
import type { AsideRunner } from "./runner.ts";

/** The scripted answer, in the pieces it is written in. */
export const BENCH_ANSWER = ["This is ", "a scripted ", "aside answer."];

/** `model: "bench:{...}"` scripts a pause before each piece (for Stop) or a failure. */
const Script = Schema.Struct({
  delayMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  fail: Schema.optionalKey(Schema.String),
});

/** The runner under `POLARIS_BENCH_HARNESS=1`: no Harness process, no model call. */
export const benchAside: AsideRunner = Effect.fn("aside.bench")(
  function* (harness, job, _cwd, progress) {
    const script = job.model?.startsWith("bench:")
      ? yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Script))(job.model.slice(6)).pipe(
          Effect.mapError(() => new HarnessError({ harness, message: "Invalid bench script" }))
        )
      : {};

    if (script.fail !== undefined)
      return yield* new HarnessError({ harness, message: script.fail });

    for (const piece of BENCH_ANSWER) {
      yield* Effect.sleep(script.delayMs ?? 0);
      yield* progress(piece);
    }

    return BENCH_ANSWER.join("");
  }
);
