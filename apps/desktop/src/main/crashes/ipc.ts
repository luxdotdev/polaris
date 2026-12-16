/** The `crashPrompt.*` requests (ADR 0145, ENG-1674); no Electron, so request tests can load it. */
import { Effect } from "effect";
import type { CrashPrompts } from "./prompt.ts";

/** What the `crashPrompt.*` requests read; absent in tests that don't build it. */
export interface CrashPromptsContext {
  readonly crashPrompts?: Pick<CrashPrompts, "optOut">;
}

export const crashPromptHandlers = (ctx: CrashPromptsContext) => ({
  "crashPrompt.optOut": () =>
    Effect.as(
      Effect.sync(() => ctx.crashPrompts?.optOut()),
      null
    ),
});
