/**
 * The hooks the view reads through, over whichever `VulnerabilitiesApi` the nearest
 * `VulnerabilitiesLayer` provides: the live IPC one by default, fixtures in previews and tests.
 */
import {
  VULNERABILITY_BOOKS_CAPABILITY,
  type VulnerabilityBooks,
  type VulnerabilityCheckout,
  type VulnerabilityFeedItem,
} from "@polaris/protocol";
import { Match } from "effect";
import {
  createLatest,
  type FeedState,
  feedEnd,
  feedReopen,
  feedStart,
  feedValue,
  resourceOf,
} from "@polaris/view-state";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import type { IpcError } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";
import { checkoutId } from "../model/books.ts";
import {
  atKey,
  EMPTY_BOOK,
  foldFeed,
  type VulnerabilitiesAt,
  type VulnerabilityBook,
} from "../model/feed.ts";
import { createListingPager, listingRunKey } from "../model/listing.ts";
import { listingStore } from "../model/store.ts";
import { isBookEmpty, type VulnerabilitiesResource } from "../model/view.ts";
import { liveVulnerabilitiesApi, type VulnerabilitiesApi } from "./api.ts";

const ApiContext = createContext<VulnerabilitiesApi>(liveVulnerabilitiesApi);

export const VulnerabilitiesLayer = ({
  api,
  children,
}: {
  readonly api: VulnerabilitiesApi;
  readonly children: ReactNode;
}) => <ApiContext.Provider value={api}>{children}</ApiContext.Provider>;

export const useVulnerabilitiesApi = () => useContext(ApiContext);

/** True when the Host's Daemon serves books, the selector and placements (ADR 0146). */
export const useBooksSupported = (hostKey: string) =>
  useApp(
    (s) =>
      s.hosts
        .find((h) => h.key === hostKey)
        ?.status.capabilities.includes(VULNERABILITY_BOOKS_CAPABILITY) ?? false
  );

/** One watch per Workspace: a new selection supersedes the last, whose late items are dropped. */
const watches = createLatest<string>();

/** A part 0's listing replaces the held one; a change's is a delta (ADR 0146). */
const listingOf = (
  item: VulnerabilityFeedItem,
  on: {
    readonly reset: (first: VulnerabilityBooks) => void;
    readonly delta: (page: VulnerabilityBooks) => void;
  }
) =>
  Match.valueTags(item, {
    Snapshot: ({ books, part }) => {
      if (books !== undefined && (part?.index ?? 0) === 0) on.reset(books);
    },
    Changed: ({ books }) => {
      if (books !== undefined) on.delta(books);
    },
  });

/** The Workspace listings the picker shows, read and kept by one pager. */
const listings = createListingPager(listingStore);

/** Tests start each scene with no request current. */
export const resetRequests = () => {
  watches.clear();
  listings.clear();
};

/**
 * The Workspace's listing, read on each connection and retry so the picker shows even when the
 * selected book fails to load; a snapshot's own listing supersedes it.
 */
export const useBookListing = (at: VulnerabilitiesAt, supported: boolean, retry = 0) => {
  const api = useVulnerabilitiesApi();
  const host = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.status);
  const { hostKey, workspaceId } = at;

  const run = listingRunKey({
    supported,
    connected: host?.state === "connected",
    epoch: host?.epoch ?? 0,
    retry,
  });

  useEffect(() => {
    if (run === null) return;
    const where = { hostKey, workspaceId };

    void listings.refresh(api.books, where);

    return () => listings.cancel(where);
  }, [api, hostKey, workspaceId, run]);
};

/**
 * The selected books' Vulnerabilities and Sweeps, live as a `ResourceView` (15-7, ADR 0145). A
 * new selection starts a new feed (Loading); a new epoch or retry reopens it keeping the last
 * book, and Host away always wins over loading or a failure.
 */
export const useVulnerabilityBook = (
  at: VulnerabilitiesAt,
  checkout: VulnerabilityCheckout | null,
  retry = 0
): VulnerabilitiesResource => {
  const api = useVulnerabilitiesApi();
  const host = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.status);
  const epoch = host?.epoch ?? 0;
  const { hostKey, workspaceId } = at;
  const selection = checkout === null ? "legacy" : checkoutId(checkout);

  const [watch, setWatch] = useState(() => ({
    selection,
    epoch,
    retry,
    feed: feedStart<VulnerabilityBook, IpcError>(),
  }));

  const feedFor = (w: typeof watch) => {
    if (w.selection !== selection) return feedStart<VulnerabilityBook, IpcError>();

    return w.epoch === epoch && w.retry === retry ? w.feed : feedReopen(w.feed);
  };

  const feed = feedFor(watch);

  useEffect(() => {
    const slot = atKey({ hostKey, workspaceId });
    const ticket = watches.begin(slot);
    let book = EMPTY_BOOK;

    const step = (
      next: (f: FeedState<VulnerabilityBook, IpcError>) => FeedState<VulnerabilityBook, IpcError>
    ) => {
      if (!watches.isCurrent(ticket)) return;
      setWatch((w) => ({ selection, epoch, retry, feed: next(feedFor(w)) }));
    };

    step((f) => f);

    const stop = api.watch({ hostKey, workspaceId }, checkout, {
      next: (item) => {
        if (!watches.isCurrent(ticket)) return;
        book = foldFeed(book, item);

        listingOf(item, {
          reset: (first) => void listings.reset(api.books, { hostKey, workspaceId }, first),
          delta: (page) => listings.delta({ hostKey, workspaceId }, page),
        });

        step((f) => feedValue(f, book));
      },
      end: (error) => step((f) => feedEnd(f, error)),
    });

    return () => {
      if (watches.isCurrent(ticket)) watches.cancel(slot);
      stop();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the selector's identity is its id
  }, [api, hostKey, workspaceId, selection, epoch, retry]);

  return resourceOf(feed, host?.state, { isEmpty: isBookEmpty });
};
