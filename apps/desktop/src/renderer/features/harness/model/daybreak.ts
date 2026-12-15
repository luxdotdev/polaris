/**
 * Daybreak in the model picker (ADR 0147, DESIGN.md Harness picker): a switch on a Codex Model
 * that takes it, the reason it's off on one that doesn't, and what a pick sends.
 */
import { MODEL_ACCESS_DENIED } from "@polaris/protocol";
import { Data } from "effect";
import type { ModelData } from "./models.ts";
import { type AccessData, takesDaybreak } from "./security.ts";

export type DaybreakRow = Data.TaggedEnum<{
  /** Not Codex, no `session.daybreak`, or a Model that doesn't take Daybreak or says nothing. */
  Hidden: Record<never, never>;
  Offered: { readonly on: boolean };
  /**
   * The account isn't granted Daybreak, with the Daemon's words. Off and disabled, except on a
   * session still running with it (`on`), which can only turn it off.
   */
  Refused: { readonly reason: string; readonly on: boolean };
}>;

export const DaybreakRow = Data.taggedEnum<DaybreakRow>();

export interface DaybreakRowInput {
  readonly harness: string;
  /** The Daemon has `session.daybreak`. */
  readonly capable: boolean;
  /** The selected Model's row; undefined when unlisted or refused. */
  readonly model: ModelData | undefined;
  readonly access: AccessData;
  readonly on: boolean;
}

export const daybreakRowOf = ({ harness, capable, model, access, on }: DaybreakRowInput) => {
  if (harness !== "codex" || !capable || model?.daybreak == null) return DaybreakRow.Hidden();

  // A Model that doesn't take Daybreak has no row, whatever the account has (DESIGN.md).
  if (model.daybreak === "unavailable") return DaybreakRow.Hidden();

  if (takesDaybreak(model)) return DaybreakRow.Offered({ on });

  return model.daybreak === "enrollmentRequired" || access.daybreak === "notGranted"
    ? DaybreakRow.Refused({ reason: MODEL_ACCESS_DENIED.daybreak, on })
    : DaybreakRow.Hidden();
};

/** `input` with `daybreak: true` when on; off leaves the key out, so it encodes as before. */
export const withDaybreak = <T extends object>(input: T, on: boolean | undefined) =>
  on === true ? { ...input, daybreak: true } : input;

/**
 * Daybreak to send with a pick: off on a listed Model that doesn't take it, so a switch away
 * from one never carries it along; an unlisted Model keeps the wish and the Daemon decides.
 * A Model that only lost the account's access keeps it: turning it off is the user's.
 */
export const daybreakFor = (model: ModelData | undefined, wanted: boolean): boolean =>
  wanted && model?.daybreak !== "unavailable" && (model === undefined || model.daybreak != null);
