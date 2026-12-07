/**
 * The providers an Agent Session draws on, in CodexBar's provider vocabulary (`PlanLimit.provider`,
 * ADR 0128), so the composer can match Plan Limits for multi-provider Harnesses.
 */

/** Harnesses on one provider whose id is the Harness's own. */
const SINGLE = new Set(["claude", "codex", "antigravity", "cursor", "copilot"]);

/**
 * OpenCode provider ids (opencode.ai/docs/providers) to CodexBar's. `opencode` (Zen) is paid from
 * credits, so it maps to none; `anthropic` and `openai` assume a subscription (the row names it).
 */
const OPENCODE = new Map([
  ["anthropic", "claude"],
  ["claude-agent", "claude"],
  ["openai", "codex"],
  ["opencode-go", "opencode"],
]);

export interface SessionProviderInput {
  readonly harness: string;
  readonly model: string | null;
  /** fx's `connected_providers` from Harness availability; null when unknown or another Harness. */
  readonly connectedProviders: ReadonlyArray<string> | null;
}

/** `openai/gpt-5.5` → `openai`; null without a prefix. */
const prefixOf = (model: string | null) => {
  const slash = model?.indexOf("/") ?? -1;

  return model === null || slash <= 0 ? null : model.slice(0, slash);
};

/** The one connected provider, or the Model's prefix among several; none when that can't decide. */
const fx = (input: SessionProviderInput): ReadonlyArray<string> | null => {
  const connected = input.connectedProviders ?? [];

  if (connected.length === 0) return null;

  if (connected.length === 1) return connected;
  const prefix = prefixOf(input.model);

  return prefix !== null && connected.includes(prefix) ? [prefix] : [];
};

const opencode = (model: string | null): ReadonlyArray<string> | null => {
  const prefix = prefixOf(model);

  if (prefix === null) return null;
  const provider = OPENCODE.get(prefix);

  return provider === undefined ? [] : [provider];
};

/**
 * The session's providers; null when they can't be told (no availability, no Model), so the
 * caller falls back to matching by Harness. Empty when the session draws on no plan.
 */
export const sessionProviders = (input: SessionProviderInput): ReadonlyArray<string> | null => {
  if (SINGLE.has(input.harness)) return [input.harness];

  if (input.harness === "fx") return fx(input);

  if (input.harness === "opencode") return opencode(input.model);

  return null;
};
