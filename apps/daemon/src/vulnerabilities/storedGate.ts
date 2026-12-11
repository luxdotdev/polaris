/**
 * Shared stored-row gate (ADR 0146): after deciding an agent command against its visible
 * projection, authoritative stored rows are consulted only here, refusing any hidden divergence
 * with the single generic `E-WRITE-UNAVAILABLE` that names nothing hidden.
 */
import type { Sweep, SweepPairing, Vulnerability, VulnerabilityRefused } from "@polaris/protocol";
import { Effect } from "effect";
import {
  firstSweepOf,
  resolveVulnerability,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";
import type { LeadSeat } from "./commands.ts";
import type { Deciding } from "./decider.ts";
import { writeUnavailable } from "./refusals.ts";

/** Two pairings name one pair's worker Task; two Sweeps of no pair are the same too. */
export const samePair = (a: SweepPairing | null | undefined, b: SweepPairing | null) =>
  a == null || b === null
    ? (a ?? null) === b
    : a.constellationId === b.constellationId &&
      a.taskId === b.taskId &&
      a.worker === b.worker &&
      a.round === b.round;

/** The running review Tasks whose paired Sweeps found `v` in `book`. */
export const runningReviews = (d: Deciding, v: Vulnerability, book: VulnerabilityBook = d.book) => [
  ...new Set(
    v.credits.flatMap((credit) => {
      const sweep = book.sweeps.get(credit.sweepId);

      return sweep?.pairing != null && d.paired.running(sweep) ? [sweep.pairing.taskId] : [];
    })
  ),
];

/** Whether `v` carries a credit from a running paired review other than the caller's own. */
const otherRunningReviews = (d: Deciding, v: Vulnerability) => {
  const own = d.paired.pairing;

  return v.credits.some((credit) => {
    const sweep = d.book.sweeps.get(credit.sweepId);

    return (
      sweep?.pairing != null &&
      d.paired.running(sweep) &&
      (own === null ||
        sweep.pairing.constellationId !== own.constellationId ||
        sweep.pairing.taskId !== own.taskId)
    );
  });
};

/** Every Sweep that found `v` is a side of a running review Task, and none is the caller's pair. */
export const anotherPairsAlone = (
  d: Deciding,
  v: Vulnerability,
  book: VulnerabilityBook = d.book
) =>
  v.credits.length > 0 &&
  v.credits.every((credit) => {
    const sweep: Sweep | undefined = book.sweeps.get(credit.sweepId);

    return (
      sweep !== undefined && d.paired.running(sweep) && !samePair(sweep.pairing, d.paired.pairing)
    );
  });

/** Whether `seat`'s Constellation first recorded `v` and every record merged into it (ADR 0146). */
export const firstFoundBy = (
  seat: LeadSeat,
  v: Vulnerability,
  book: VulnerabilityBook
): boolean => {
  const first = firstSweepOf(v);

  if (first === undefined || !seat.sweeps.has(first)) return false;

  return v.merged.every((id) => {
    const member = book.vulnerabilities.get(id);
    const memberFirst = member === undefined ? undefined : firstSweepOf(member);

    return memberFirst !== undefined && seat.sweeps.has(memberFirst);
  });
};

/** Whether `seat`'s Constellation has any Sweep credit on `v` or a record merged into it. */
const creditedBy = (seat: LeadSeat, v: Vulnerability, book: VulnerabilityBook): boolean =>
  v.credits.some((credit) => seat.sweeps.has(credit.sweepId)) ||
  v.merged.some(
    (id) =>
      book.vulnerabilities.get(id)?.credits.some((credit) => seat.sweeps.has(credit.sweepId)) ===
      true
  );

/**
 * Whether `v` is credited to more than one open Constellation in `seats` (V-379): either two seats
 * both match `firstFoundBy`, or another open seat also holds a credit on `v` or a merged record.
 */
export const sharedAcrossSeats = (
  seats: ReadonlyArray<LeadSeat>,
  v: Vulnerability,
  book: VulnerabilityBook
): boolean => {
  const owners = seats.filter((seat) => firstFoundBy(seat, v, book));

  return (
    owners.length > 1 ||
    (owners.length === 1 &&
      seats.some((other) => other !== owners[0] && creditedBy(other, v, book)))
  );
};

/**
 * The unique seat whose Constellation's Sweeps first recorded `v` and everything merged into it,
 * with no other open seat held by the same Lead also credited on `v` (ADR 0146, V-379).
 */
export const seatFor = (
  seats: ReadonlyArray<LeadSeat>,
  v: Vulnerability,
  book: VulnerabilityBook
): LeadSeat | undefined => {
  const owners = seats.filter((seat) => firstFoundBy(seat, v, book));

  if (owners.length !== 1) return undefined;
  const owner = owners[0]!;

  return seats.some((other) => other !== owner && creditedBy(other, v, book)) ? undefined : owner;
};

export interface StoredGateCheck {
  readonly seen: Vulnerability;
  readonly requireSameId?: boolean;
  readonly requireSameStatus?: boolean;
  readonly requireNoHiddenMerge?: boolean;
  readonly requireNoRunningReviews?: boolean;
  readonly allowOwnReview?: boolean;
  readonly requireNotUserReopened?: boolean;
  readonly requireSeat?: LeadSeat;
  readonly requireNotAnotherPairsAlone?: boolean;
}

const storedCheckFails = (d: Deciding, stored: Vulnerability, check: StoredGateCheck): boolean => {
  if (check.requireSameId && stored.id !== check.seen.id) return true;

  if (check.requireSameStatus && stored.status !== check.seen.status) return true;

  if (check.requireNoHiddenMerge && stored.merged.length !== check.seen.merged.length) return true;

  if (check.requireNotUserReopened && stored.reopenedByUser === true) return true;

  if (check.requireSeat !== undefined && !firstFoundBy(check.requireSeat, stored, d.book))
    return true;

  if (check.requireNotAnotherPairsAlone && stored !== check.seen && anotherPairsAlone(d, stored))
    return true;

  if (!check.requireNoRunningReviews) return false;

  return check.allowOwnReview
    ? otherRunningReviews(d, stored)
    : runningReviews(d, stored).length > 0;
};

/**
 * Validate authoritative stored rows for `checks`; refuse any hidden divergence with the single
 * generic `E-WRITE-UNAVAILABLE` that names nothing hidden.
 */
export const storedGate = (
  d: Deciding,
  checks: ReadonlyArray<StoredGateCheck>
): Effect.Effect<ReadonlyArray<Vulnerability>, VulnerabilityRefused> => {
  const resolved: Array<Vulnerability> = [];

  for (const check of checks) {
    const stored = resolveVulnerability(d.book, check.seen.id);

    if (stored === undefined || storedCheckFails(d, stored, check))
      return Effect.fail(writeUnavailable());
    resolved.push(stored);
  }

  return Effect.succeed(resolved);
};
