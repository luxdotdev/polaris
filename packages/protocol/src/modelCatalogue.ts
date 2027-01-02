/**
 * The canonical Model catalogue per Harness and shared Model-id normalization.
 *
 * Harnesses still report their live Models dynamically (`models.ts`), so this
 * list is the known set shared by Usage pricing (`@polaris/client/usage`) and
 * Product Telemetry (ADR 0142, folding unlisted Models to `custom`).
 */
import type { KnownHarnessKind } from "./harnesses.ts";

/**
 * Canonical Polaris Model ids offered per Harness. Every `KnownHarnessKind` in
 * `HARNESS_CATALOGUE` has an entry; effort-suffixed Antigravity ids normalize
 * to their base Model id through `canonicalModelId`.
 */
export const MODEL_CATALOGUE = {
  claude: [
    "claude-opus-5-6",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
    "claude-opus-4-6",
    "claude-opus-4-5",
    "claude-opus-4-1",
    "claude-sonnet-5-6",
    "claude-sonnet-5-5",
    "claude-sonnet-5",
    "claude-sonnet-4-6",
    "claude-sonnet-4-5",
    "claude-haiku-5-5",
    "claude-haiku-4-5",
    "claude-fable-5-2",
    "claude-fable-5-1",
    "claude-fable-5",
    "claude-mythos-5-2",
    "claude-mythos-5-1",
    "claude-mythos-5",
  ],
  codex: [
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-astra",
    "gpt-6-sol",
    "gpt-6-luna",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.6-luna",
    "gpt-5.5",
    "gpt-5.4",
    "gpt-5.4-mini",
    "gpt-5.4-nano",
    "gpt-5.3-codex",
    "gpt-5.3-codex-spark",
    "gpt-5.2-codex",
    "gpt-5.2",
    "gpt-5.1-codex-max",
    "gpt-5.1-codex",
    "gpt-5.1-codex-mini",
    "gpt-5-codex",
    "gpt-5",
  ],
  opencode: [
    "gemini-helium",
    "deepseek-v4.1-flash",
    "claude-opus-5-6",
    "gpt-6.3-astra",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-fable-5-2",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-6.1-sol",
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-4-hydrogen",
    "gemini-4-argon",
    "grok-4.7",
    "grok-4.6",
    "deepseek-v4-pro",
    "deepseek-v4-flash",
    "kimi-k3.1-pro",
    "kimi-k3",
    "glm-5.4",
    "glm-5.3",
    "mistral-large-4",
  ],
  antigravity: [
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-4-hydrogen",
    "gemini-4-argon",
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-3.1-pro-preview",
    "gemini-3-flash-preview",
    "gemini-2.5-pro",
    "gemini-2.5-flash",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "gemini-pro-orchestrator",
    "gemini-pro-orchestrator-neon",
    "gemini-pro-orchestrator-argon",
  ],
  copilot: [
    "gemini-helium",
    "claude-opus-5-6",
    "gpt-6.3-astra",
    "claude-opus-5-5",
    "claude-opus-4-8",
    "claude-sonnet-5-5",
    "claude-sonnet-5",
    "claude-sonnet-4-6",
    "claude-haiku-5-5",
    "claude-haiku-4-5",
    "claude-fable-5-2",
    "claude-fable-5-1",
    "claude-fable-5",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-astra",
    "gpt-6-sol",
    "gpt-6-luna",
    "gpt-5.6-sol",
    "gpt-5.6-luna",
    "gpt-5.4-nano",
    "gpt-5.3-codex",
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-4-hydrogen",
    "gemini-4-argon",
    "gemini-3.8-flash",
    "grok-4.7",
    "grok-4.6",
    "grok-4.5",
    "kimi-k3",
    "mai-code-2",
    "mai-code-2-flash",
    "mai-code-1.1-flash",
  ],
  cursor: [
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-sonnet-4-6",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-6.1-sol",
    "gemini-4-neon",
    "gemini-4-carbon",
    "composer-2.5",
    "auto-smart",
  ],
  fx: [
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-astra",
    "gpt-6-sol",
    "gpt-6-luna",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.6-luna",
    "grok-4.7",
    "grok-4.6",
    "grok-4.5",
  ],
  muse: ["muse-ember-1.1", "muse-spark-1.3"],
} as const satisfies Readonly<Record<KnownHarnessKind, ReadonlyArray<string>>>;

/**
 * Model ids no Harness offers any more (ADR 0147: the Daybreak ids, retired 2026-12-18).
 * They stay known so past Turns still price, label and fold to their own id.
 */
export const RETIRED_MODEL_IDS = ["gpt-daybreak-blue-latest", "gpt-daybreak-red-latest"] as const;

export type CatalogueModelId =
  | (typeof MODEL_CATALOGUE)[KnownHarnessKind][number]
  | (typeof RETIRED_MODEL_IDS)[number];

/** Deduplicated canonical Model ids across `MODEL_CATALOGUE` and `RETIRED_MODEL_IDS`. */
export const CATALOGUE_MODELS: ReadonlyArray<CatalogueModelId> = [
  ...new Set<CatalogueModelId>([...Object.values(MODEL_CATALOGUE).flat(), ...RETIRED_MODEL_IDS]),
];

const CATALOGUE_MODEL_SET: ReadonlySet<string> = new Set(CATALOGUE_MODELS);

/** Shorthand or alternate Polaris/Harness Model ids mapped to their canonical id. */
export const MODEL_ID_ALIASES = {
  "daybreak-blue": "gpt-daybreak-blue-latest",
  "daybreak-blue-latest": "gpt-daybreak-blue-latest",
  "daybreak-red": "gpt-daybreak-red-latest",
  "daybreak-red-latest": "gpt-daybreak-red-latest",
} as const satisfies Readonly<Record<string, CatalogueModelId>>;

const ALIAS_MAP: ReadonlyMap<string, CatalogueModelId> = new Map(Object.entries(MODEL_ID_ALIASES));

const EFFORT_SUFFIX = /-(?:none|minimal|low|medium|high|xhigh|max)$/;

const BRACKET_OPTIONS = /\[[^\]]*\]$/;

const VERTEX_QUALIFIER = /@(?:default|us|eu|apac|global|\d{8})$/;

const CLAUDE_DOTTED = /^(claude-(?:opus|sonnet|haiku|fable|mythos)-)(\d+)\.(\d+)(.*)$/;

const EFFORT_FAMILY = /^(?:gemini|claude)-/;

const stripEffort = (id: string): string => {
  if (CATALOGUE_MODEL_SET.has(id)) return id;
  const stripped = id.replace(EFFORT_SUFFIX, "");

  if (stripped === id) return id;

  return CATALOGUE_MODEL_SET.has(stripped) || EFFORT_FAMILY.test(id) ? stripped : id;
};

/**
 * Normalizes a Harness-reported Model id to its canonical Polaris id: strips
 * provider prefixes, bracket option tags (`[1m]`, Cursor options), Vertex `@…`
 * qualifiers, dotted Claude versions (`claude-opus-5.5` → `claude-opus-5-5`),
 * known aliases (`daybreak-blue`), and trailing effort suffixes
 * (`gemini-4-neon-medium` → `gemini-4-neon`). Preserves a trailing `-fast`
 * marker so pricing can distinguish priority/fast rates.
 */
export const canonicalModelId = (id: string): string => {
  const trimmed = id.trim();

  if (trimmed === "") return "";
  const slash = trimmed.lastIndexOf("/");
  const bare = slash === -1 ? trimmed : trimmed.slice(slash + 1);
  const fast = bare.endsWith("-fast");
  let core = fast ? bare.slice(0, -"-fast".length) : bare;

  core = core.replace(BRACKET_OPTIONS, "").replace(VERTEX_QUALIFIER, "");
  core = core.replace(CLAUDE_DOTTED, "$1$2-$3$4");
  core = ALIAS_MAP.get(core) ?? core;
  core = stripEffort(core);
  core = ALIAS_MAP.get(core) ?? core;

  return fast ? `${core}-fast` : core;
};

/** Whether `id` (after canonicalization, ignoring `-fast`) is a known or retired Model id. */
export const isCatalogueModel = (id: string): boolean => {
  const canonical = canonicalModelId(id);
  const base = canonical.endsWith("-fast") ? canonical.slice(0, -"-fast".length) : canonical;

  return CATALOGUE_MODEL_SET.has(base);
};
