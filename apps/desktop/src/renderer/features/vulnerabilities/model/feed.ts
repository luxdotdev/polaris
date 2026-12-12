/**
 * The Workspace's Vulnerabilities and Sweeps as `vulnerabilities.watch` delivers them: a
 * Snapshot (in parts with a selector, ADR 0146), then changed records. A merged record leaves.
 */
import type {
  Sweep,
  Vulnerability,
  VulnerabilityFeedItem,
  VulnerabilityId,
  VulnerabilityPlacement,
  WorkspaceId,
} from "@polaris/protocol";
import { type BookListing, mergeListing } from "./books.ts";
import { Match } from "effect";

/** Where the view reads from: one Workspace on one Host. */
export interface VulnerabilitiesAt {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
}

export const atKey = (at: VulnerabilitiesAt) => `${at.hostKey}\u0000${at.workspaceId}`;

export interface VulnerabilityBook {
  /** Never a merged-away record; in the order recorded. */
  readonly vulnerabilities: ReadonlyArray<Vulnerability>;
  /** Oldest first. */
  readonly sweeps: ReadonlyArray<Sweep>;
  /** Each record's home and other books; empty when the watch gave no selector. */
  readonly placements: ReadonlyMap<VulnerabilityId, VulnerabilityPlacement>;
  /** The Workspace's books as the last part 0 or change listed them. */
  readonly books: BookListing | null;
  /** Snapshot parts still to come; 0 once the snapshot is whole. */
  readonly partsRemaining: number;
}

export const EMPTY_BOOK: VulnerabilityBook = {
  vulnerabilities: [],
  sweeps: [],
  placements: new Map(),
  books: null,
  partsRemaining: 0,
};

/** `12` of `V-12` or `S-12`, as `recordNumber` reads a branded id. */
const numberOf = (id: string) => Number(id.slice(2));

const upsert = <A extends { readonly id: string }>(
  current: ReadonlyArray<A>,
  changed: ReadonlyArray<A>,
  keep: (a: A) => boolean
): ReadonlyArray<A> => {
  const byId = new Map(current.map((a) => [a.id, a]));

  for (const a of changed) byId.set(a.id, a);

  return [...byId.values()].filter(keep).toSorted((a, b) => numberOf(a.id) - numberOf(b.id));
};

const place = (
  current: ReadonlyMap<VulnerabilityId, VulnerabilityPlacement>,
  changed: ReadonlyArray<VulnerabilityPlacement> | undefined
) => {
  if (changed === undefined || changed.length === 0) return current;
  const next = new Map(current);

  for (const p of changed) next.set(p.vulnerabilityId, p);

  return next;
};

const LIVE = (v: Vulnerability) => v.mergedInto === null;

export const foldFeed = (book: VulnerabilityBook, item: VulnerabilityFeedItem): VulnerabilityBook =>
  Match.valueTags(item, {
    Snapshot: ({ list, part, books }) => {
      // Part 0 (or an unparted snapshot) replaces what is held; later parts add to it.
      const base = part === undefined || part.index === 0 ? EMPTY_BOOK : book;

      return {
        vulnerabilities: upsert(base.vulnerabilities, list.vulnerabilities, LIVE),
        sweeps: upsert(base.sweeps, list.sweeps, () => true),
        placements: place(base.placements, list.placements),
        // Part 0's listing is the first page; it replaces nothing a later page or delta added.
        books:
          books === undefined
            ? base === EMPTY_BOOK
              ? null
              : book.books
            : mergeListing(base.books, books),
        partsRemaining: part?.remaining ?? 0,
      };
    },
    Changed: ({ vulnerabilities, sweeps, placements, books }) => ({
      vulnerabilities: upsert(book.vulnerabilities, vulnerabilities, LIVE),
      sweeps: upsert(book.sweeps, sweeps, () => true),
      placements: place(book.placements, placements),
      // A delta: the books and Loops that changed, put in place by key.
      books: books === undefined ? book.books : mergeListing(book.books, books),
      partsRemaining: book.partsRemaining,
    }),
  });
