/** The books a Worktree's path held before both of its directories were made again (ADR 0129). */
import { bookKeyOfSweep, type Sweep, type SweepId } from "@polaris/protocol";
import { listed, type VulnerabilityBook } from "../store/vulnerabilities.ts";
import { bookKeyString } from "./bookMetadata.ts";
import { type CheckoutScope, sameGeneration, sweepInCheckout } from "./scope.ts";

export interface EarlierBook {
  /** The book's handle in the listing: its oldest Sweep. */
  readonly handle: SweepId;
  readonly sweeps: number;
  readonly open: number;
}

/**
 * No removal was recorded at this path, yet neither directory is the one these Sweeps saw, so
 * whether it is the same Worktree is unknown. `shown` is the book the caller already reads.
 */
export const earlierBooks = (
  all: VulnerabilityBook,
  shown: VulnerabilityBook,
  scope: CheckoutScope
): ReadonlyArray<EarlierBook> => {
  if (scope.worktreeId === undefined) return [];
  const books = new Map<string, Array<Sweep>>();

  for (const sweep of all.sweeps.values()) {
    if (!sameGeneration(sweep, scope) || sweepInCheckout(sweep, scope)) continue;
    const key = bookKeyString(bookKeyOfSweep(sweep));

    books.set(key, [...(books.get(key) ?? []), sweep]);
  }

  return [...books.values()].flatMap((sweeps) => {
    if (sweeps.every(({ id }) => shown.sweeps.has(id))) return [];
    const ids = new Set(sweeps.map(({ id }) => id));

    const open = listed(all).filter(
      (v) => v.status === "open" && v.credits.some(({ sweepId }) => ids.has(sweepId))
    );

    return [{ handle: sweeps[0]!.id, sweeps: sweeps.length, open: open.length }];
  });
};
