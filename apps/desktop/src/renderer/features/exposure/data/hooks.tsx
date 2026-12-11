/**
 * The hooks the view reads through, over whichever `ExposureApi` the nearest `ExposureLayer`
 * provides: the live IPC one by default, fixtures in previews and tests.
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
import { type ExposureAt, readView, updateView } from "../model/store.ts";
import type { ExposureResource, TaggedSnapshot } from "../model/view.ts";
import { type ExposureApi, liveExposureApi } from "./api.ts";

const ApiContext = createContext<ExposureApi>(liveExposureApi);

export const ExposureLayer = ({
  api,
  children,
}: {
  readonly api: ExposureApi;
  readonly children: ReactNode;
}) => <ApiContext.Provider value={api}>{children}</ApiContext.Provider>;

export const useExposureApi = () => useContext(ApiContext);

const useHostStatus = (hostKey: string) =>
  useApp((s) => s.hosts.find((h) => h.key === hostKey)?.status);

/**
 * The checkout's Services, live as a `ResourceView`: the watch folds into a `FeedState` and
 * resolves with Connection State at render, so Host away always wins over loading or a failure.
 */
export const useExposureSnapshot = (
  at: ExposureAt,
  environment: string | null,
  retry = 0
): ExposureResource => {
  const api = useExposureApi();
  const host = useHostStatus(at.hostKey);
  const epoch = host?.epoch ?? 0;
  const { hostKey, workspaceId, sessionId } = at;

  const [watch, setWatch] = useState(() => ({
    epoch,
    environment,
    retry,
    feed: feedStart<TaggedSnapshot, IpcError>(),
  }));

  // A new epoch, environment or retry reopens the feed in this render, keeping the last snapshot.
  const sameWatch =
    watch.epoch === epoch && watch.environment === environment && watch.retry === retry;

  const feed = sameWatch ? watch.feed : feedReopen(watch.feed);

  useEffect(() => {
    let active = true;

    const step = (
      next: (f: FeedState<TaggedSnapshot, IpcError>) => FeedState<TaggedSnapshot, IpcError>
    ) => {
      if (!active) return;
      setWatch((w) => ({
        epoch,
        environment,
        retry,
        feed: next(
          w.epoch === epoch && w.environment === environment && w.retry === retry
            ? w.feed
            : feedReopen(w.feed)
        ),
      }));
    };

    step((f) => f);

    const stop = api.watch({ hostKey, workspaceId, sessionId }, environment, {
      next: (value) => step((f) => feedValue(f, { value, environment })),
      end: (error) => step((f) => feedEnd(f, error)),
    });

    return () => {
      active = false;
      stop();
    };
  }, [api, hostKey, workspaceId, sessionId, environment, epoch, retry]);

  return resourceOf(feed, host?.state, {
    isEmpty: (s) => s.value.services.length === 0,
  });
};

/** The checkout's Requests environments; none while they load or when Requests can't say. */
export const useEnvironments = (at: ExposureAt): ReadonlyArray<string> => {
  const api = useExposureApi();
  const epoch = useHostStatus(at.hostKey)?.epoch ?? 0;
  const [names, setNames] = useState<ReadonlyArray<string>>([]);
  const { hostKey, workspaceId, sessionId } = at;

  useEffect(() => {
    return api.environments({ hostKey, workspaceId, sessionId }, { next: setNames });
  }, [api, hostKey, workspaceId, sessionId, epoch]);

  return names;
};

/** Probes one Service; the feed sends the answers, so this only tracks it running or refused. */
export const useProbe = (at: ExposureAt) => {
  const api = useExposureApi();

  return async (service: string) => {
    const view = readView(at);

    if (view.probing.includes(service)) return;
    const { [service]: _, ...errors } = view.probeError;

    updateView(at, { probing: [...view.probing, service], probeError: errors });
    const result = await api.probe(at, service, view.environment);
    const after = readView(at);

    updateView(at, {
      probing: after.probing.filter((s) => s !== service),
      probeError: result.ok
        ? after.probeError
        : { ...after.probeError, [service]: result.error.message },
    });
  };
};
