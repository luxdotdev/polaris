/**
 * The hooks the view reads through, over whichever `VulnerabilitiesApi` the nearest
 * `VulnerabilitiesLayer` provides: the live IPC one by default, fixtures in previews and tests.
 */
import {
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
import {
  EMPTY_BOOK,
  foldFeed,
  type VulnerabilitiesAt,
  type VulnerabilityBook,
} from "../model/feed.ts";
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

/**
 * The Workspace's Vulnerabilities and Sweeps, live as a `ResourceView` (15-7, ADR 0145). The
 * watch folds into a `FeedState` and resolves with Connection State at render, so Host away
 * always wins over loading or a failure, and a new epoch or retry reopens keeping the last book.
 */
export const useVulnerabilityBook = (at: VulnerabilitiesAt, retry = 0): VulnerabilitiesResource => {
  const api = useVulnerabilitiesApi();
  const host = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.status);
  const epoch = host?.epoch ?? 0;
  const { hostKey, workspaceId } = at;

  const [watch, setWatch] = useState(() => ({
    epoch,
    retry,
    feed: feedStart<VulnerabilityBook, IpcError>(),
  }));

  // A new epoch or manual retry reopens the feed in this render, keeping the last book.
  const sameWatch = watch.epoch === epoch && watch.retry === retry;
  const feed = sameWatch ? watch.feed : feedReopen(watch.feed);

  useEffect(() => {
    let active = true;
    let book = EMPTY_BOOK;

    const step = (
      next: (f: FeedState<VulnerabilityBook, IpcError>) => FeedState<VulnerabilityBook, IpcError>
    ) => {
      if (!active) return;
      setWatch((w) => ({
        epoch,
        retry,
        feed: next(w.epoch === epoch && w.retry === retry ? w.feed : feedReopen(w.feed)),
      }));
    };

    step((f) => f);

    const stop = api.watch(
      { hostKey, workspaceId },
      {
        next: (item) => {
          book = foldFeed(book, item);
          step((f) => feedValue(f, book));
        },
        end: (error) => step((f) => feedEnd(f, error)),
      }
    );

    return () => {
      active = false;
      stop();
    };
  }, [api, hostKey, workspaceId, epoch, retry]);

  return resourceOf(feed, host?.state, { isEmpty: isBookEmpty });
};
