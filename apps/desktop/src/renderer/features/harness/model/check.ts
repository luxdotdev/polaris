/**
 * Whether a Host's Harness report is in (catalog 06-13, ADR 0145): checking, reported, or a Host
 * that can't report now (not connected, or a Daemon without `harness.availability`).
 */
import { Data } from "effect";

export type AvailabilityCheck = Data.TaggedEnum<{
  Checking: Record<never, never>;
  Reported: Record<never, never>;
  /** Its drivers are offered with status unknown; nothing says whether one is ready. */
  CannotCheck: Record<never, never>;
}>;

export const AvailabilityCheck = Data.taggedEnum<AvailabilityCheck>();

export interface CheckInput {
  /** Connected, with the `harness.availability` capability. */
  readonly canWatch: boolean;
  readonly reported: boolean;
}

export const availabilityCheckOf = ({ canWatch, reported }: CheckInput): AvailabilityCheck => {
  if (!canWatch) return AvailabilityCheck.CannotCheck();

  return reported ? AvailabilityCheck.Reported() : AvailabilityCheck.Checking();
};

export type BelowCards = Data.TaggedEnum<{
  /** The report is in and no Harness is ready: the panel lists each, with Check again. */
  NotReady: Record<never, never>;
  /** The "Other harnesses" link. */
  Others: Record<never, never>;
}>;

export const BelowCards = Data.taggedEnum<BelowCards>();

/** "No harness is ready" only from a report that says so, never from a check that can't happen. */
export const belowCardsOf = (check: AvailabilityCheck, noneReady: boolean): BelowCards =>
  AvailabilityCheck.$is("Reported")(check) && noneReady
    ? BelowCards.NotReady()
    : BelowCards.Others();
