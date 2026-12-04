/**
 * Gated security Models in the picker (ENG-1084, DESIGN.md Harness picker): the Security
 * filter, the access badges, and why a gated Model can't be picked. `access` is the Harness
 * account's, as `harness.models` reports it; `daybreak` comes from Codex, `cvp` from Claude.
 */
import { MODEL_ACCESS_DENIED, type ModelAccess } from "@polaris/protocol";
import type { Plain } from "../../../../shared/api.ts";
import type { ModelData } from "./models.ts";

export type AccessData = Plain<ModelAccess>;

export const UNKNOWN_ACCESS: AccessData = { daybreak: "unknown", cvp: "unknown" };

export type ModelFilter = "all" | "security";

/** The Models the filter leaves; "all" leaves the list as it is. */
export const filterModels = (
  filter: ModelFilter,
  models: ReadonlyArray<ModelData>
): ReadonlyArray<ModelData> => (filter === "security" ? models.filter((m) => m.security) : models);

/** Whether the Security filter is worth offering: the Harness lists a security Model. */
export const offersSecurity = (models: ReadonlyArray<ModelData>) => models.some((m) => m.security);

/** The badge on a Model's row: only for access the account has been granted. */
export const accessBadge = (model: ModelData, access: AccessData): string | null => {
  if (model.gate === "daybreak") return access.daybreak === "granted" ? "Daybreak access" : null;

  return model.security && access.cvp === "granted" ? "CVP: Defense Access" : null;
};

/** The short badge beside the selected Model in the composer chip. */
export const chipBadge = (model: ModelData | undefined, access: AccessData): string | null =>
  model !== undefined && model.gate !== "daybreak" && accessBadge(model, access) !== null
    ? "CVP"
    : null;

/**
 * Why a Model can't be picked, or null when it can. Only a known refusal blocks: unknown
 * access is left to the Harness, which refuses with the same words.
 */
export const unavailableReason = (model: ModelData, access: AccessData): string | null =>
  model.gate === "daybreak" && access.daybreak === "notGranted"
    ? MODEL_ACCESS_DENIED.daybreak
    : null;
