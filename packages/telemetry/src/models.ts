/**
 * Closed Harness and Model catalogues for Product Telemetry (ADR 0142, ENG-1382).
 * Any Harness or Model outside these catalogues folds to `"custom"`, so free strings
 * (such as private endpoints or local fine-tunes) never leave the Host.
 */
import {
  CATALOGUE_MODELS,
  canonicalModelId,
  HARNESS_CATALOGUE,
  type CatalogueModelId,
  type KnownHarnessKind,
} from "@polaris/protocol";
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
  "muse",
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
 * Closed list of canonical Model IDs recognized by Product Telemetry, derived
 * from `@polaris/protocol`'s `MODEL_CATALOGUE`. Every other Model ID folds to `"custom"`.
 */
export const TELEMETRY_MODEL_CATALOGUE: ReadonlyArray<CatalogueModelId> = CATALOGUE_MODELS;

export type KnownTelemetryModel = (typeof TELEMETRY_MODEL_CATALOGUE)[number];

export const TELEMETRY_MODELS = [...TELEMETRY_MODEL_CATALOGUE, CUSTOM_CATALOGUE_VALUE] as const;

export const TelemetryModel = Schema.Literals(TELEMETRY_MODELS);

export type TelemetryModel = typeof TelemetryModel.Type;

/**
 * A Model ID on the list polaris.lux.dev serves, added after this build (ADR 0172). A raw name
 * becomes one only by matching that list (`foldOutgoingModel`), so private names stay `custom`.
 */
export const ServedModel = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+$/),
  Schema.isMaxLength(64)
).pipe(Schema.brand("ServedModel"));

export type ServedModel = typeof ServedModel.Type;

/** A Model a Daemon may report: this build's catalogue, a served Model, or `custom`. */
export const OutgoingModel = Schema.Union([TelemetryModel, ServedModel]);

export type OutgoingModel = typeof OutgoingModel.Type;

/** The answer of `TELEMETRY_MODELS_URL`. */
export const ServedModelList = Schema.Struct({
  models: Schema.Array(ServedModel).check(Schema.isMaxLength(1000)),
});

export type ServedModelList = typeof ServedModelList.Type;

const KNOWN_MODEL_MAP: ReadonlyMap<string, KnownTelemetryModel> = new Map(
  TELEMETRY_MODEL_CATALOGUE.map((id) => [id, id])
);

const SNAPSHOT_DATE_SUFFIX = /-(?:20\d{2}-\d{2}-\d{2}|20\d{6})$/;

const FAST_SUFFIX = "-fast";

const lookupKnownModel = (candidate: string): KnownTelemetryModel | undefined => {
  const direct = KNOWN_MODEL_MAP.get(candidate);

  if (direct !== undefined) return direct;

  const withoutDate = candidate.replace(SNAPSHOT_DATE_SUFFIX, "");

  return withoutDate === candidate ? undefined : KNOWN_MODEL_MAP.get(withoutDate);
};

/**
 * Normalizes a raw Model ID into the closed `TelemetryModel` union via
 * `canonicalModelId`. Models outside the catalogue encode as `"custom"`.
 */
export const normalizeTelemetryModel = (raw: string | null | undefined): TelemetryModel => {
  if (raw === null || raw === undefined) return CUSTOM_CATALOGUE_VALUE;
  const canonical = canonicalModelId(raw.toLowerCase());

  if (canonical === "") return CUSTOM_CATALOGUE_VALUE;

  const match = lookupKnownModel(canonical);

  if (match !== undefined) return match;

  if (canonical.endsWith(FAST_SUFFIX)) {
    const baseMatch = lookupKnownModel(canonical.slice(0, -FAST_SUFFIX.length));

    if (baseMatch !== undefined) return baseMatch;
  }

  return CUSTOM_CATALOGUE_VALUE;
};

const EFFORT_SUFFIX = /-(?:none|minimal|low|medium|high|xhigh|max)$/;

/** `normalizeTelemetryModel`, then the served Models; anything in neither stays `custom`. */
export const foldOutgoingModel = (
  raw: string | null | undefined,
  served: ReadonlyMap<string, ServedModel>
): OutgoingModel => {
  const known = normalizeTelemetryModel(raw);

  if (known !== CUSTOM_CATALOGUE_VALUE || raw === null || raw === undefined || served.size === 0)
    return known;

  let candidate = canonicalModelId(raw.toLowerCase());

  for (const suffix of [/$/, /-fast$/, EFFORT_SUFFIX, SNAPSHOT_DATE_SUFFIX]) {
    candidate = candidate.replace(suffix, "");
    const match = served.get(candidate);

    if (match !== undefined) return match;
  }

  return CUSTOM_CATALOGUE_VALUE;
};

export const isKnownTelemetryModel = (id: string): id is KnownTelemetryModel =>
  KNOWN_MODEL_MAP.has(id);
