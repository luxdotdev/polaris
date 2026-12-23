/**
 * Daybreak as a session option (ADR 0147): Codex's Daybreak Blue is a program a Turn requests
 * on a Model that takes it, not a Model id. The retired alias ids map forward here.
 */
import { Result, Schema } from "effect";
import type { DaybreakAccess, Model, ModelId } from "./models.ts";

/** The Model a retired Daybreak Blue id maps to, and the default for Sweeps. */
export const DAYBREAK_DEFAULT_MODEL = "gpt-6-sol";

/** Ids that named Daybreak Blue as a Model; OpenAI retires the alias on 2026-12-18. */
export const LEGACY_DAYBREAK_BLUE_IDS: ReadonlyArray<string> = [
  "gpt-daybreak-blue-latest",
  "daybreak-blue-latest",
  "daybreak-blue",
];

/** Ids that named Daybreak Red; Polaris never requests it. */
export const LEGACY_DAYBREAK_RED_IDS: ReadonlyArray<string> = [
  "gpt-daybreak-red-latest",
  "daybreak-red-latest",
  "daybreak-red",
];

const DAYBREAK_RED_REFUSED = `Polaris doesn't run Daybreak Red. Choose ${DAYBREAK_DEFAULT_MODEL} with Daybreak on instead.`;

/** A pick that named Daybreak Red: refused, never mapped to Daybreak Blue or run without it. */
export class DaybreakRedRefused extends Schema.TaggedError<DaybreakRedRefused>()(
  "DaybreakRedRefused",
  { model: Schema.String, message: Schema.String }
) {}

/** A Model and its Daybreak, wherever they travel together. */
export interface DaybreakPick {
  readonly model: ModelId | null;
  readonly daybreak: boolean;
}

/** `openai/Daybreak-Blue ` → the provider prefix and the bare id, lower-cased. */
const split = (model: string) => {
  const trimmed = model.trim();
  const slash = trimmed.lastIndexOf("/");

  return {
    prefix: trimmed.slice(0, slash + 1),
    bare: trimmed.slice(slash + 1).toLowerCase(),
  };
};

/** `model` is a retired Daybreak Blue or Red id, with or without a provider prefix. */
export const isLegacyDaybreakId = (model: ModelId): boolean => {
  const { bare } = split(model);

  return LEGACY_DAYBREAK_BLUE_IDS.includes(bare) || LEGACY_DAYBREAK_RED_IDS.includes(bare);
};

/**
 * The one place a retired Daybreak id is read: a Blue id becomes `gpt-6-sol` with Daybreak on
 * (its provider prefix kept), a Red id is refused, and any other pick passes with `daybreak`
 * absent or null read as off.
 */
export const normalizeDaybreak = (pick: {
  readonly model: ModelId | null;
  readonly daybreak?: boolean | null | undefined;
}): Result.Result<DaybreakPick, DaybreakRedRefused> => {
  const daybreak = pick.daybreak === true;

  if (pick.model === null) return Result.succeed({ model: null, daybreak });
  const { prefix, bare } = split(pick.model);

  if (LEGACY_DAYBREAK_RED_IDS.includes(bare))
    return Result.fail(
      new DaybreakRedRefused({ model: pick.model, message: DAYBREAK_RED_REFUSED })
    );

  if (LEGACY_DAYBREAK_BLUE_IDS.includes(bare))
    return Result.succeed({ model: `${prefix}${DAYBREAK_DEFAULT_MODEL}`, daybreak: true });

  return Result.succeed({ model: pick.model, daybreak });
};

/**
 * A saved pick with a retired Blue id mapped forward; anything else is returned as it is. A Red
 * id stays intact, so whatever runs the pick refuses it.
 */
export const normalizedPick = <
  T extends { readonly model?: ModelId | null; readonly daybreak?: boolean },
>(
  choice: T
) => {
  const result = normalizeDaybreak({ model: choice.model ?? null, daybreak: choice.daybreak });

  if (
    Result.isFailure(result) ||
    result.success.model === null ||
    result.success.model === choice.model
  )
    return choice;

  return { ...choice, model: result.success.model, daybreak: true };
};

/**
 * The account's Daybreak from its Models: granted when any takes it, not granted when the
 * Harness reports Daybreak and none does, unknown when no Model reports it.
 */
export const daybreakAccessOf = (
  models: ReadonlyArray<Pick<Model, "daybreak">>
): DaybreakAccess => {
  if (models.some((model) => model.daybreak === "available")) return "granted";

  return models.some((model) => model.daybreak != null) ? "notGranted" : "unknown";
};
