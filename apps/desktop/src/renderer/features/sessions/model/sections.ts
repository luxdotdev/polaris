/**
 * The sidebar's sections (Paper 12, 12b): Pinned on top in pin order, then the sessions,
 * then Reviews, a Reviewer's and walkthrough's own sessions. Pure, so it is tested.
 */
import { isReviewSession, needsYou } from "../../../routes/topBar.ts";
import type { SessionEntry } from "../../../store/hostModel.ts";

export { isReviewSession };

export interface Sections<T> {
  readonly pinned: ReadonlyArray<T>;
  readonly sessions: ReadonlyArray<T>;
  readonly reviews: ReadonlyArray<T>;
}

const pinnedAt = (entry: SessionEntry) => entry.session.pinnedAt ?? null;

/**
 * Splits rows (in sidebar order) into sections. A pinned session stays in Pinned even when
 * it needs you (owner, 2026-10-12); pins keep the order they were made in.
 */
export const sectionsOf = <T>(
  items: ReadonlyArray<T>,
  entryOf: (item: T) => SessionEntry
): Sections<T> => {
  const pinned = items
    .filter((i) => pinnedAt(entryOf(i)) !== null)
    .sort((a, b) => (pinnedAt(entryOf(a)) ?? "").localeCompare(pinnedAt(entryOf(b)) ?? ""));

  const rest = items.filter((i) => pinnedAt(entryOf(i)) === null);

  return {
    pinned,
    sessions: rest.filter((i) => !isReviewSession(entryOf(i).session)),
    reviews: rest.filter((i) => isReviewSession(entryOf(i).session)),
  };
};

/** One of the reviews needs you and isn't dismissed (`quiet`), as its row shows. */
export const reviewsHeld = (
  reviews: ReadonlyArray<SessionEntry>,
  quiet: (entry: SessionEntry) => boolean = () => false
) => reviews.some((e) => !quiet(e) && needsYou(e));

/** Reviews opens on its own while one of its sessions needs you (owner, 2026-10-12). */
export const reviewsOpen = (
  reviews: ReadonlyArray<SessionEntry>,
  folded: boolean | undefined,
  quiet?: (entry: SessionEntry) => boolean
) => reviewsHeld(reviews, quiet) || folded === false;
