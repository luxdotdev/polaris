/**
 * Closed Harness and Model catalogues for Product Telemetry (ADR 0142, ENG-1382).
 * Any Harness or Model outside these catalogues folds to `"custom"`, so free strings
 * (such as private endpoints or local fine-tunes) never leave the Host.
 */
import { HARNESS_CATALOGUE, type KnownHarnessKind } from "@polaris/protocol";
import { Schema } from "effect";

export const CUSTOM_CATALOGUE_VALUE = "custom" as const;

const KNOWN_HARNESS_TUPLE = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
  "copilot",
  "cursor",
  "fx",
] as const satisfies ReadonlyArray<KnownHarnessKind>;

export const TELEMETRY_HARNESSES = [...KNOWN_HARNESS_TUPLE, CUSTOM_CATALOGUE_VALUE] as const;

export const TelemetryHarness = Schema.Literals(TELEMETRY_HARNESSES);

export type TelemetryHarness = typeof TelemetryHarness.Type;

const KNOWN_HARNESS_SET: ReadonlySet<string> = new Set(
  HARNESS_CATALOGUE.map((entry) => entry.kind)
);

const isTelemetryHarness = Schema.is(TelemetryHarness);

/** Folds any Harness outside `HARNESS_CATALOGUE` to `"custom"`. */
export const normalizeTelemetryHarness = (raw: string | null | undefined): TelemetryHarness => {
  if (raw === null || raw === undefined) return CUSTOM_CATALOGUE_VALUE;
  const trimmed = raw.trim().toLowerCase();

  if (KNOWN_HARNESS_SET.has(trimmed) && isTelemetryHarness(trimmed)) return trimmed;

  return CUSTOM_CATALOGUE_VALUE;
};

/**
 * Closed list of canonical Model IDs recognized by Product Telemetry.
 * Every other Model ID folds to `"custom"`.
 */
export const TELEMETRY_MODEL_CATALOGUE = [
  // Anthropic Claude
  "claude-opus-5-5",
  "claude-opus-5-5-fast",
  "claude-opus-5",
  "claude-opus-5-fast",
  "claude-opus-4-8",
  "claude-opus-4-8-fast",
  "claude-opus-4-7",
  "claude-opus-4-6",
  "claude-opus-4-5",
  "claude-opus-4-1",
  "claude-opus-4",
  "claude-sonnet-5-5",
  "claude-sonnet-5",
  "claude-sonnet-4-6",
  "claude-sonnet-4-5",
  "claude-sonnet-4",
  "claude-haiku-4-5",
  "claude-fable-5-1",
  "claude-fable-5",
  "claude-mythos-5-2",
  "claude-mythos-5-1",
  "claude-mythos-5",
  // OpenAI / Codex / fx
  "gpt-6.2-sol",
  "gpt-6.2-sol-fast",
  "gpt-6.2-astra",
  "gpt-6.2-astra-fast",
  "gpt-6.2-luna",
  "gpt-6.1-sol",
  "gpt-6-sol",
  "gpt-6-astra",
  "gpt-6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
  "gpt-5.5-fast",
  "gpt-5.5-pro",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5.3-codex",
  "gpt-5.3-codex-spark",
  "gpt-5.2-codex",
  "gpt-5.2",
  "gpt-5.1-codex",
  "gpt-5.1-codex-max",
  "gpt-5.1-codex-mini",
  "gpt-5.1",
  "gpt-5-codex",
  "gpt-5",
  "gpt-5-mini",
  "gpt-daybreak-blue-latest",
  "gpt-daybreak-red-latest",
  "o3",
  "o3-mini",
  "o3-pro",
  "o4-mini",
  // Google / Antigravity Gemini
  "gemini-4-neon",
  "gemini-4-neon-xhigh",
  "gemini-4-neon-high",
  "gemini-4-neon-medium",
  "gemini-4-neon-low",
  "gemini-4-hydrogen",
  "gemini-4-hydrogen-high",
  "gemini-4-hydrogen-medium",
  "gemini-4-hydrogen-low",
  "gemini-3.8-flash",
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-pro",
  "gemini-3.1-pro-preview",
  "gemini-3.1-flash-lite",
  "gemini-3-pro",
  "gemini-3-flash",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  // DeepSeek
  "deepseek-chat",
  "deepseek-reasoner",
] as const;

export type KnownTelemetryModel = (typeof TELEMETRY_MODEL_CATALOGUE)[number];

export const TELEMETRY_MODELS = [...TELEMETRY_MODEL_CATALOGUE, CUSTOM_CATALOGUE_VALUE] as const;

export const TelemetryModel = Schema.Literals(TELEMETRY_MODELS);

export type TelemetryModel = typeof TelemetryModel.Type;

const KNOWN_MODEL_MAP: ReadonlyMap<string, KnownTelemetryModel> = new Map(
  TELEMETRY_MODEL_CATALOGUE.map((id) => [id, id])
);

const CONTEXT_SUFFIX = /\[[^\]]*\]$/;

const SNAPSHOT_DATE_SUFFIX = /-(?:20\d{2}-\d{2}-\d{2}|20\d{6})$/;

/** Strip provider prefix (`anthropic/…`), context suffix (`[1m]`) and known snapshot date. */
const stripModelDecorations = (raw: string): string => {
  const lowered = raw.trim().toLowerCase();
  const slash = lowered.indexOf("/");
  const unprefixed = slash === -1 ? lowered : lowered.slice(slash + 1);

  return unprefixed.replace(CONTEXT_SUFFIX, "");
};

/**
 * Normalizes a raw Model ID into the closed `TelemetryModel` union.
 * Models outside the catalogue encode as `"custom"`.
 */
export const normalizeTelemetryModel = (raw: string | null | undefined): TelemetryModel => {
  if (raw === null || raw === undefined) return CUSTOM_CATALOGUE_VALUE;
  const cleaned = stripModelDecorations(raw);

  const direct = KNOWN_MODEL_MAP.get(cleaned);

  if (direct !== undefined) return direct;

  const withoutDate = cleaned.replace(SNAPSHOT_DATE_SUFFIX, "");
  const undated = KNOWN_MODEL_MAP.get(withoutDate);

  if (undated !== undefined) return undated;

  if (cleaned.startsWith("claude-")) {
    const dashed = withoutDate.replaceAll(".", "-");
    const claudeMatch = KNOWN_MODEL_MAP.get(dashed);

    if (claudeMatch !== undefined) return claudeMatch;
  }

  return CUSTOM_CATALOGUE_VALUE;
};

export const isKnownTelemetryModel = (id: string): id is KnownTelemetryModel =>
  KNOWN_MODEL_MAP.has(id);
