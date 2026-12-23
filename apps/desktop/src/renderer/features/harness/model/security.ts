/**
 * Gated security Models in the picker (ENG-1084, DESIGN.md Harness picker): the Security
 * filter, the access badges, and why a gated Model or Daybreak (ADR 0147) can't be picked.
 * `access` is the Harness account's, as `harness.models` reports it.
 */
import {
  DAYBREAK_UNAVAILABLE_ON_MODEL,
  isLegacyDaybreakId,
  MODEL_ACCESS_DENIED,
  type ModelAccess,
  type ModelGate,
  normalizeDaybreak,
} from "@polaris/protocol";
import { Result } from "effect";
import type { Plain } from "../../../../shared/api.ts";
import { defaultChoice, findModel, type ModelChoice, type ModelData } from "./models.ts";

export type AccessData = Plain<ModelAccess>;

/** Codex's retired Daybreak Blue alias, still a gated row on Daemons before ADR 0147. */
export const DAYBREAK_BLUE = "gpt-daybreak-blue-latest";

/** The Model takes Daybreak as a session option (ADR 0147). */
export const takesDaybreak = (model: ModelData | undefined) => model?.daybreak === "available";

/** The badge on a Model that takes Daybreak, when the account has it. */
export const DAYBREAK_ACCESS = "Daybreak access";

/**
 * What the Security filter keeps: a security Model, or one that takes Daybreak, granted or
 * awaiting enrolment (as the old Daybreak Blue row counted either way).
 */
const isSecurity = (model: ModelData) =>
  model.security || takesDaybreak(model) || model.daybreak === "enrollmentRequired";

export const UNKNOWN_ACCESS: AccessData = { daybreak: "unknown", cvp: "unknown" };

export type ModelFilter = "all" | "security";

/** The Models the filter leaves; "all" leaves the list as it is. */
export const filterModels = (
  filter: ModelFilter,
  models: ReadonlyArray<ModelData>
): ReadonlyArray<ModelData> => (filter === "security" ? models.filter(isSecurity) : models);

/** Whether the Security filter is worth offering: the Harness lists a security Model. */
export const offersSecurity = (models: ReadonlyArray<ModelData>) => models.some(isSecurity);

/**
 * The badge on a Model's row: only for access the account has been granted. `withoutDaybreak`: the
 * surface has no Daybreak switch, so a Model that takes it isn't badged for it.
 */
export const accessBadge = (
  model: ModelData,
  access: AccessData,
  withoutDaybreak = false
): string | null => {
  if (withoutDaybreak && takesDaybreak(model)) return null;

  if (model.gate === "daybreak" || takesDaybreak(model))
    return access.daybreak === "granted" ? DAYBREAK_ACCESS : null;

  return model.security && access.cvp === "granted" ? "CVP: Defense Access" : null;
};

/** The short badge beside the selected Model in the composer chip. */
export const chipBadge = (model: ModelData | undefined, access: AccessData): string | null =>
  model !== undefined &&
  model.gate !== "daybreak" &&
  !takesDaybreak(model) &&
  accessBadge(model, access) !== null
    ? "CVP"
    : null;

/**
 * The access program a Model id needs, listed or not, as the Daemon names them (`gateOf`). Every
 * retired Daybreak id, Red too and with a provider prefix, is held by Daybreak.
 */
export const gateOfId = (id: string | null): ModelGate | null => {
  if (id === null) return null;
  const base = id.replace(/\[[^\]]*\]$/, "");

  if (isLegacyDaybreakId(base)) return "daybreak";

  return base === "mythos" || base.startsWith("claude-mythos-") ? "mythos" : null;
};

/** A Harness's `harness.models` answer as the gate reads it. */
export interface Listing {
  readonly models: ReadonlyArray<ModelData>;
  readonly access: AccessData;
  /** "answered" once the Harness listed its Models; a failed listing leaves access unknown. */
  readonly state: "loading" | "answered" | "failed";
}

/**
 * Why Daybreak can't run on `row`: the Model doesn't take it (said first, whatever the account
 * has), or the account lacks it.
 */
const daybreakRefusal = (listing: Listing, row: ModelData | undefined): string | null => {
  if (row?.daybreak === "unavailable") return DAYBREAK_UNAVAILABLE_ON_MODEL;

  return listing.access.daybreak === "notGranted" || row?.daybreak === "enrollmentRequired"
    ? MODEL_ACCESS_DENIED.daybreak
    : null;
};

/**
 * Why the account can't run `model` (with Daybreak when `daybreak`), or null when nothing says
 * so. Daybreak is refused when not granted or the Model doesn't take it; Mythos when the
 * Harness listed its Models without granting CVP (it lists Mythos only for accounts that have
 * it); Daybreak Red always. Unknown access is left to the Daemon.
 */
export const refusal = (
  listing: Listing,
  model: string | null,
  daybreak = false
): string | null => {
  const pick = normalizeDaybreak({ model, daybreak });

  if (Result.isFailure(pick)) return pick.failure.message;
  const row = findModel(listing.models, model);

  // An older Daemon lists the retired alias as a gated row of its own.
  if (row?.gate === "daybreak")
    return listing.access.daybreak === "notGranted" ? MODEL_ACCESS_DENIED.daybreak : null;

  // The effective pick: a retired id reads as gpt-6-sol with Daybreak on.
  if (pick.success.daybreak)
    return daybreakRefusal(listing, findModel(listing.models, pick.success.model));

  if ((row?.gate ?? gateOfId(model)) === "mythos")
    return listing.state === "answered" && listing.access.cvp !== "granted"
      ? MODEL_ACCESS_DENIED.mythos
      : null;

  return null;
};

/** Whether a send of `model` must wait: it is gated and the listing that decides isn't in. */
export const awaitingAccess = (listing: Listing, model: string | null, daybreak = false) =>
  listing.state === "loading" && (daybreak || gateOfId(model) !== null);

/** Why a listed Model's row can't be picked, or null when it can. */
export const unavailableReason = (model: ModelData, access: AccessData): string | null =>
  refusal({ models: [model], access, state: "answered" }, model.id);

export interface GrantedChoice {
  readonly choice: ModelChoice | null;
  /** Why a saved or remembered Model was set aside, and what starts instead; null when kept. */
  readonly note: string | null;
}

/**
 * A saved or remembered Model the account can't run gives way to the Harness's default among
 * the Models it can, so a new session never starts on a refused one.
 */
export const grantedChoice = (
  harness: string,
  choice: ModelChoice | null,
  listing: Listing
): GrantedChoice => {
  const reason = choice === null ? null : refusal(listing, choice.model, choice.daybreak === true);

  if (reason === null) return { choice, note: null };

  const fallback = defaultChoice(
    harness,
    listing.models.filter((m) => refusal(listing, m.id) === null)
  );

  const name =
    fallback?.model == null
      ? "the default model"
      : (findModel(listing.models, fallback.model)?.name ?? fallback.model);

  return { choice: fallback, note: `${reason}, so this session starts on ${name}.` };
};
