/**
 * How full an OpenCode session's context window is, as `ContextUsed`. Each
 * `session.step.ended` gives the tokens its model call carried; the window is the Model's
 * `limit.context` from `GET /api/model`. A compaction reports its summary's size when the
 * provider counted it; otherwise the next model call says what the new window holds.
 */
import { HarnessEvent } from "../HarnessDriver.ts";
import type * as P from "./protocol.ts";

/** The tokens one model call carried, counted as OpenCode's TUI counts its context. */
export const contextTokens = (tokens: P.Tokens) =>
  tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write;

const modelKey = (model: Pick<P.ModelRef, "providerID" | "id">) =>
  `${model.providerID}/${model.id}`;

export class OpenCodeContext {
  private readonly windows = new Map<string, number>();
  private model: P.ModelRef | null = null;
  private used: number | null = null;
  private compacting: { readonly before: number | null } | null = null;

  /** The context windows of every Model OpenCode lists. */
  setWindows(models: ReadonlyArray<P.ModelInfo>) {
    for (const model of models)
      if (model.limit !== undefined && model.limit.context > 0)
        this.windows.set(modelKey(model), model.limit.context);
  }

  /** The Model in use has no known window: OpenCode's listing was still loading when read. */
  missingWindow() {
    return this.model !== null && !this.windows.has(modelKey(this.model));
  }

  /** A model call began on `model`. */
  stepStarted(model: P.ModelRef) {
    this.model = model;
  }

  /** A model call finished: the window it carried. */
  stepEnded(tokens: P.Tokens) {
    this.used = contextTokens(tokens);

    return HarnessEvent.ContextUsed({ usedTokens: this.used, windowTokens: this.window() });
  }

  compactionStarted() {
    this.compacting = { before: this.used };
  }

  /** The report for a finished compaction; null while OpenCode has said nothing of the window. */
  compactionEnded(reason: "auto" | "manual", tokens: P.Tokens | undefined) {
    const before = (this.compacting ?? { before: this.used }).before;
    const after = tokens?.output ?? null;
    this.compacting = null;
    this.used = after ?? this.used;

    if (this.used === null) return null;

    return HarnessEvent.ContextUsed({
      usedTokens: this.used,
      windowTokens: this.window(),
      compacted: { trigger: reason, beforeTokens: before, afterTokens: after },
    });
  }

  private window(): number | null {
    return this.model === null ? null : (this.windows.get(modelKey(this.model)) ?? null);
  }
}
