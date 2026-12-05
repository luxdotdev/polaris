/**
 * The Workspace's Vulnerabilities and Sweeps as `vulnerabilities.watch` delivers them: a
 * Snapshot, then changed records. A record merged into another leaves the list.
 */
import {
  type Sweep,
  type Vulnerability,
  type VulnerabilityFeedItem,
  type WorkspaceId,
} from "@polaris/protocol";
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
}

export const EMPTY_BOOK: VulnerabilityBook = { vulnerabilities: [], sweeps: [] };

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

const LIVE = (v: Vulnerability) => v.mergedInto === null;

export const foldFeed = (book: VulnerabilityBook, item: VulnerabilityFeedItem): VulnerabilityBook =>
  Match.valueTags(item, {
    Snapshot: ({ list }) => ({
      vulnerabilities: upsert([], list.vulnerabilities, LIVE),
      sweeps: upsert([], list.sweeps, () => true),
    }),
    Changed: ({ vulnerabilities, sweeps }) => ({
      vulnerabilities: upsert(book.vulnerabilities, vulnerabilities, LIVE),
      sweeps: upsert(book.sweeps, sweeps, () => true),
    }),
  });
