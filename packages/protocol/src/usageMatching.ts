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

/** Words a scope groups Models with, never part of a Model's name. */
const FILLER = new Set(["model", "models", "the", "all", "family"]);

/** Words a Model id may add to the name its scope uses ("gpt-5.3-codex-spark" is "GPT-5.3 Spark"). */
const QUALIFIERS = new Set(["codex", "thinking", "think", "fast", "latest", "preview"]);

/** A snapshot date (`20261001`): part of the id, never a version. */
const SNAPSHOT = /^\d{8}$/;

/** Lowercase words, letters and digits apart ("opus4" is "opus", "4"). */
const tokens = (name: string) =>
  name
    .toLowerCase()
    .split(/[^a-z0-9]+|(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/)
    .filter((t) => t !== "" && !FILLER.has(t) && !SNAPSHOT.test(t));

const numeric = (t: string | undefined) => t !== undefined && /^\d+$/.test(t);

/** Where `want` ends inside `have` from `start`, skipping qualifiers between its words; -1 if not. */
const endOfMatch = (want: ReadonlyArray<string>, have: ReadonlyArray<string>, start: number) => {
  let k = start;

  for (const w of want) {
    while (have[k] !== w && k > start && QUALIFIERS.has(have[k] ?? "")) k++;

    if (have[k] !== w) return -1;
    k++;
  }

  return k;
};

/** One alternative inside the Model's words, never stopping inside a version. */
const covers = (want: ReadonlyArray<string>, have: ReadonlyArray<string>) =>
  want.length > 0 &&
  have.some((_, i) => {
    const end = endOfMatch(want, have, i);

    return end !== -1 && !(numeric(want.at(-1)) && numeric(have[end]));
  });

/** An alias without a version ("opus") names its family: the scope's version doesn't count. */
const unversioned = (want: ReadonlyArray<string>, have: ReadonlyArray<string>) =>
  !have.some(numeric) &&
  covers(
    want.filter((t) => !numeric(t)),
    have
  );

/**
 * "Opus" covers `claude-opus-5-5`, "Opus 5.5" the `opus` alias, "GPT-5.3 Spark"
 * `gpt-5.3-codex-spark`, "Claude and GPT models" both families; "GPT-5" never covers `gpt-5.5`.
 */
export const scopeCovers = (scope: string, model: string | null): boolean => {
  if (model === null) return false;
  const have = tokens(model);

  return scope.split(/\s*(?:,|&|\band\b|\bor\b)\s*/i).some((alternative) => {
    const want = tokens(alternative);

    return covers(want, have) || unversioned(want, have);
  });
};
