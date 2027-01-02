/**
 * The lab behind each Model: the company that made it (ENG-1390). Derived on the server from the
 * Model id a Report already carries, so /stats collects nothing new.
 */
import { type CatalogueModelId, canonicalModelId } from "@polaris/protocol";

export const LABS = [
  "Anthropic",
  "OpenAI",
  "Google",
  "xAI",
  "DeepSeek",
  "Moonshot AI",
  "Zhipu AI",
  "Mistral AI",
  "Microsoft",
  "Cursor",
  "Meta",
] as const;

export type Lab = (typeof LABS)[number];

const anthropic = "Anthropic";

const openai = "OpenAI";

const google = "Google";

/** Every catalogue Model, by name: the compiler refuses a catalogue Model left out. */
export const CATALOGUE_LABS = {
  "gemini-helium": "Google",
  "deepseek-v4.1-flash": "DeepSeek",
  "claude-opus-5-6": anthropic,
  "claude-opus-5-5": anthropic,
  "claude-opus-5": anthropic,
  "claude-opus-4-8": anthropic,
  "claude-opus-4-7": anthropic,
  "claude-opus-4-6": anthropic,
  "claude-opus-4-5": anthropic,
  "claude-opus-4-1": anthropic,
  "claude-sonnet-5-6": anthropic,
  "claude-sonnet-5-5": anthropic,
  "claude-sonnet-5": anthropic,
  "claude-sonnet-4-6": anthropic,
  "claude-sonnet-4-5": anthropic,
  "claude-haiku-5-5": anthropic,
  "claude-haiku-4-5": anthropic,
  "claude-fable-5-2": anthropic,
  "claude-fable-5-1": anthropic,
  "claude-fable-5": anthropic,
  "claude-mythos-5-2": anthropic,
  "claude-mythos-5-1": anthropic,
  "claude-mythos-5": anthropic,
  "gpt-6.3-astra": openai,
  "gpt-6.2-sol": openai,
  "gpt-6.2-astra": openai,
  "gpt-6.1-sol": openai,
  "gpt-6.1-terra": openai,
  "gpt-6-astra": openai,
  "gpt-6-sol": openai,
  "gpt-6-luna": openai,
  "gpt-5.6-sol": openai,
  "gpt-5.6-terra": openai,
  "gpt-5.6-luna": openai,
  "gpt-5.5": openai,
  "gpt-5.4": openai,
  "gpt-5.4-mini": openai,
  "gpt-5.4-nano": openai,
  "gpt-5.3-codex": openai,
  "gpt-5.3-codex-spark": openai,
  "gpt-5.2-codex": openai,
  "gpt-5.2": openai,
  "gpt-5.1-codex-max": openai,
  "gpt-5.1-codex": openai,
  "gpt-5.1-codex-mini": openai,
  "gpt-5-codex": openai,
  "gpt-5": openai,
  "gpt-daybreak-blue-latest": openai,
  "gpt-daybreak-red-latest": openai,
  "gemini-4-neon": google,
  "gemini-4-carbon": google,
  "gemini-4-hydrogen": google,
  "gemini-4-argon": google,
  "gemini-3.8-flash": google,
  "gemini-3.7-flash": google,
  "gemini-3.6-flash": google,
  "gemini-3.5-flash": google,
  "gemini-3.1-pro-preview": google,
  "gemini-3-flash-preview": google,
  "gemini-2.5-pro": google,
  "gemini-2.5-flash": google,
  "gemini-pro-orchestrator": google,
  "gemini-pro-orchestrator-neon": google,
  "gemini-pro-orchestrator-argon": google,
  "grok-4.7": "xAI",
  "grok-4.6": "xAI",
  "grok-4.5": "xAI",
  "deepseek-v4-pro": "DeepSeek",
  "deepseek-v4-flash": "DeepSeek",
  "kimi-k3.1-pro": "Moonshot AI",
  "kimi-k3": "Moonshot AI",
  "glm-5.4": "Zhipu AI",
  "glm-5.3": "Zhipu AI",
  "mistral-large-4": "Mistral AI",
  "mai-code-2": "Microsoft",
  "mai-code-2-flash": "Microsoft",
  "mai-code-1.1-flash": "Microsoft",
  "composer-2.5": "Cursor",
  "auto-smart": "Cursor",
  "muse-ember-1.1": "Meta",
  "muse-spark-1.3": "Meta",
} as const satisfies Readonly<Record<CatalogueModelId, Lab>>;

const CATALOGUE_LAB_MAP: ReadonlyMap<string, Lab> = new Map(Object.entries(CATALOGUE_LABS));

/** Telemetry Model ids outside `MODEL_CATALOGUE` (older or retired Models) go by family. */
const FAMILIES: ReadonlyArray<readonly [RegExp, Lab]> = [
  [/^claude-/, anthropic],
  [/^(?:gpt-|o\d)/, openai],
  [/^gemini-/, google],
  [/^grok-/, "xAI"],
  [/^deepseek-/, "DeepSeek"],
  [/^kimi-/, "Moonshot AI"],
  [/^glm-/, "Zhipu AI"],
  [/^mistral-/, "Mistral AI"],
  [/^mai-/, "Microsoft"],
  [/^muse-/, "Meta"],
];

/** The lab that made a Model, from its id as a Report carries it; null for `custom` or unknown ids. */
export const labOf = (modelId: string): Lab | null => {
  const canonical = canonicalModelId(modelId);
  const base = canonical.endsWith("-fast") ? canonical.slice(0, -"-fast".length) : canonical;
  const known = CATALOGUE_LAB_MAP.get(base);

  if (known !== undefined) return known;

  return FAMILIES.find(([pattern]) => pattern.test(base))?.[1] ?? null;
};
