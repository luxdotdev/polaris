import type { HarnessError } from "../harness/HarnessDriver.ts";
import type { InlineHarness } from "../suggestedReply/rules.ts";
import type { Effect, Scope } from "effect";

/** One Aside question for a Harness: text in, text out, no tools and nothing saved. */
export interface AsideJob {
  readonly instructions: string;
  readonly prompt: string;
  readonly model: string | null;
  readonly effort: string | null;
  /** Codex's Daybreak Blue, from a Suggested Reply fallback that has it on (ADR 0147). */
  readonly daybreak?: boolean;
}

/**
 * Answers one job in `cwd`, calling `progress` with each piece of text as it is written, and
 * returns the whole answer. Closing the scope stops the Harness process.
 */
export type AsideRunner = (
  harness: InlineHarness,
  job: AsideJob,
  cwd: string,
  progress: (text: string) => Effect.Effect<void>,
  /** Run on any sign of life from the Harness process, text or not: it resets the silence deadline. */
  alive: Effect.Effect<void>
) => Effect.Effect<string, HarnessError, Scope.Scope>;
