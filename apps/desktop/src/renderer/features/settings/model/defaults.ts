/**
 * Settings → Harnesses' defaults as the Harness picker reads them: the saved
 * Model for each Harness the user hasn't picked one for on this page. A
 * Harness with no saved Model keeps the picker's own default (`defaultChoice`).
 */
import { isLegacyDaybreakId, normalizeDaybreak } from "@polaris/protocol";
import { Result } from "effect";
import type { SessionDefaults } from "../../../../shared/api.ts";

export interface SavedChoice {
  readonly model: string | null;
  readonly effort: string | null;
  readonly daybreak?: boolean;
}

/** A saved retired Daybreak Blue id reads as gpt-6-sol with Daybreak on (ADR 0147). */
export const forwardSaved = (model: string, effort: string | null): SavedChoice => {
  if (!isLegacyDaybreakId(model)) return { model, effort };
  const pick = normalizeDaybreak({ model });

  // A saved Daybreak Red id stays as it is: the send check refuses it with its words.
  return Result.isSuccess(pick)
    ? { model: pick.success.model, effort, daybreak: true }
    : { model, effort };
};

/**
 * `daybreak`: the Host takes Daybreak as a session option, so a saved retired Daybreak id maps
 * forward; an older Daemon still runs the alias.
 */
export const withSavedModels = <
  Picks extends Readonly<Partial<Record<string, SavedChoice | null>>>,
>(
  picked: Picks,
  defaults: SessionDefaults,
  { daybreak = false }: { readonly daybreak?: boolean } = {}
): Picks => {
  const saved = Object.entries(defaults).flatMap(([kind, d]) =>
    d.model === null || picked[kind] !== undefined
      ? []
      : [
          [
            kind,
            daybreak ? forwardSaved(d.model, d.effort) : { model: d.model, effort: d.effort },
          ] as const,
        ]
  );

  return saved.length === 0 ? picked : { ...Object.fromEntries(saved), ...picked };
};
