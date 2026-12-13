/**
 * A Workspace's book listing as the picker holds it (ADR 0146): a snapshot's part 0 or a fresh
 * read replaces it and pages on from `next`; a feed's delta and later pages merge by key.
 */
import type { VulnerabilityBooks } from "@polaris/protocol";
import { createLatest } from "@polaris/view-state";
import type { Result } from "../../../../shared/api.ts";
import { type BookListing, entryKeyOf, mergeListing } from "./books.ts";
import { atKey, type VulnerabilitiesAt } from "./feed.ts";

export type ListingFetch = (
  at: VulnerabilitiesAt,
  cursor: string | null
) => Promise<Result<VulnerabilityBooks>>;

export interface ListingStore {
  readonly get: (at: VulnerabilitiesAt) => BookListing | null;
  readonly set: (at: VulnerabilitiesAt, listing: BookListing) => void;
}

export interface ListingPager {
  /** Reads the whole listing from its first page, which replaces what is held. */
  readonly refresh: (fetch: ListingFetch, at: VulnerabilitiesAt) => Promise<void>;
  /** A snapshot's part 0: its page replaces what is held, and paging goes on from its `next`. */
  readonly reset: (
    fetch: ListingFetch,
    at: VulnerabilitiesAt,
    first: VulnerabilityBooks
  ) => Promise<void>;
  /** A feed's `Changed.books`: put in place by key, and kept over any page asked for before it. */
  readonly delta: (at: VulnerabilitiesAt, page: BookListing) => void;
  readonly cancel: (at: VulnerabilitiesAt) => void;
  readonly clear: () => void;
}

/** 50 pages of 100: past that the picker says how many it doesn't list. */
export const LISTING_PAGES_MAX = 50;

/** When the listing must be read again: each connection and retry, never while the Host is away. */
export const listingRunKey = (host: {
  readonly supported: boolean;
  readonly connected: boolean;
  readonly epoch: number;
  readonly retry: number;
}) => (host.supported && host.connected ? `${host.epoch}:${host.retry}` : null);

const entryKeys = (listing: BookListing) => [
  ...listing.books.map(entryKeyOf),
  ...listing.loops.map(entryKeyOf),
];

export const createListingPager = (
  store: ListingStore,
  pagesMax = LISTING_PAGES_MAX
): ListingPager => {
  const latest = createLatest<string>();
  /** Per Workspace, the sequence number of each entry's last delta. */
  const deltas = new Map<string, Map<string, number>>();
  let seq = 0;

  const deltaAfter = (at: VulnerabilitiesAt, asked: number) => {
    const seen = deltas.get(atKey(at));

    return (key: string) => (seen?.get(key) ?? -1) > asked;
  };

  /** A page asked for at `asked`, without the entries a later delta already put in place. */
  const land = (at: VulnerabilitiesAt, page: BookListing, replace: boolean, asked: number) => {
    const newer = deltaAfter(at, asked);
    const held = store.get(at);

    const fresh: BookListing = {
      ...page,
      books: page.books.filter((b) => !newer(entryKeyOf(b))),
      loops: page.loops.filter((l) => !newer(entryKeyOf(l))),
    };

    const base: BookListing | null =
      replace && held !== null
        ? {
            books: held.books.filter((b) => newer(entryKeyOf(b))),
            loops: held.loops.filter((l) => newer(entryKeyOf(l))),
          }
        : held;

    store.set(at, mergeListing(base, fresh));
  };

  const pageOn = async (
    ticket: ReturnType<typeof latest.begin>,
    fetch: ListingFetch,
    at: VulnerabilitiesAt,
    from: { cursor: string | null; replace: boolean; pages: number }
  ) => {
    let { cursor, replace } = from;

    for (let page = from.pages; page < pagesMax; page += 1) {
      const asked = seq;
      const answer = await fetch(at, cursor);

      if (!latest.isCurrent(ticket) || !answer.ok) return;
      land(at, answer.value, replace, asked);
      replace = false;
      cursor = answer.value.next ?? null;

      if (cursor === null) return;
    }
  };

  return {
    refresh: (fetch, at) =>
      pageOn(latest.begin(atKey(at)), fetch, at, { cursor: null, replace: true, pages: 0 }),
    reset: (fetch, at, first) => {
      const ticket = latest.begin(atKey(at));

      land(at, first, true, seq);
      const next = first.next ?? null;

      return next === null
        ? Promise.resolve()
        : pageOn(ticket, fetch, at, { cursor: next, replace: false, pages: 1 });
    },
    delta: (at, page) => {
      seq += 1;
      const slot = atKey(at);
      const seen = deltas.get(slot) ?? new Map<string, number>();

      for (const key of entryKeys(page)) seen.set(key, seq);
      deltas.set(slot, seen);
      store.set(at, mergeListing(store.get(at), page));
    },
    cancel: (at) => latest.cancel(atKey(at)),
    clear: () => {
      latest.clear();
      deltas.clear();
    },
  };
};
