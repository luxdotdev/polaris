/**
 * Daybreak in the model picker (ADR 0147, DESIGN.md Harness picker): a switch on a Codex Model
 * that takes it, the reason it's off on one that doesn't, and what a pick sends.
 */
import { MODEL_ACCESS_DENIED } from "@polaris/protocol";
import { Data } from "effect";
import type { ModelData } from "./models.ts";
import { type AccessData, takesDaybreak } from "./security.ts";

export type DaybreakRow = Data.TaggedEnum<{
  /** Not Codex, a Daemon without `session.daybreak`, or a Model that reports nothing. */
  Hidden: Record<never, never>;
  Offered: { readonly on: boolean };
  /** Shown switched off, with why. */
  Refused: { readonly reason: string };
}>;

export const DaybreakRow = Data.taggedEnum<DaybreakRow>();

export const NOT_ON_THIS_MODEL = "Not available on this model";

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

  if (takesDaybreak(model)) return DaybreakRow.Offered({ on });

  const denied = model.daybreak === "enrollmentRequired" || access.daybreak === "notGranted";

  return DaybreakRow.Refused({ reason: denied ? MODEL_ACCESS_DENIED.daybreak : NOT_ON_THIS_MODEL });
};

/**
 * Daybreak to send with a pick: off on a listed Model that doesn't take it, so a switch away
 * from one never carries it along; an unlisted Model keeps the wish and the Daemon decides.
 */
export const daybreakFor = (model: ModelData | undefined, wanted: boolean): boolean =>
  wanted && (model === undefined || takesDaybreak(model));
