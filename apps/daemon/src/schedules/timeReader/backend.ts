import type { Effect, Option, Scope } from "effect";
import type { HarnessError } from "../../harness/HarnessDriver.ts";
import type { StructuredJob } from "../../inline/structured.ts";
import type { InlineHarness } from "../../suggestedReply/rules.ts";
import type { TimeAnswer } from "./prompt.ts";

/** Runs one structured job; none when the Harness answered but not in the answer's shape. */
export type TimeBackend = (
  harness: InlineHarness,
  job: StructuredJob,
  cwd: string
) => Effect.Effect<Option.Option<TimeAnswer>, HarnessError, Scope.Scope>;
