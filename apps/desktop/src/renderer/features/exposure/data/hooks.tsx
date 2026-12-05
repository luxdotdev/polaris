/**
 * The hooks the view reads through, over whichever `ExposureApi` the nearest `ExposureLayer`
 * provides: the live IPC one by default, fixtures in previews and tests.
 */
import type { ExposureSnapshot } from "@polaris/protocol";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import type { IpcError } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";
import { type ExposureAt, readView, updateView } from "../model/store.ts";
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

export type Loaded<A> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: A }
  | { readonly status: "failed"; readonly error: IpcError };

const LOADING = { status: "loading" } as const;

const useHostConnection = (hostKey: string) => {
  const epoch = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.status.epoch ?? 0);

  const connected = useApp(
    (s) => s.hosts.find((h) => h.key === hostKey)?.status.state === "connected"
  );

  return { epoch, connected };
};

/** A snapshot with the environment it was scanned in: origins differ between environments. */
export type SnapshotState =
  | { readonly status: "loading" }
  | {
      readonly status: "ready";
      readonly value: ExposureSnapshot;
      readonly environment: string | null;
    }
  | { readonly status: "failed"; readonly error: IpcError };

/** Whether `state` is the chosen environment's: only then may its origins show or be probed. */
export const isCurrent = (state: SnapshotState, environment: string | null) =>
  state.status === "ready" && state.environment === environment;

/**
 * The checkout's Services, live. The watch ends with the connection and opens again on each new
 * epoch. Once a snapshot has arrived, an ending watch keeps it, shown as of its scan, whichever
 * of the stream's end and the Host's state comes first; it fails only with nothing to show.
 * After an environment switch the last snapshot stays, tagged with its own environment.
 */
export const useExposureSnapshot = (at: ExposureAt, environment: string | null): SnapshotState => {
  const api = useExposureApi();
  const { epoch, connected } = useHostConnection(at.hostKey);
  const [state, setState] = useState<SnapshotState>(LOADING);
  const away = useRef(!connected);
  const { hostKey, workspaceId, sessionId } = at;

  useEffect(() => {
    away.current = !connected;
  }, [connected]);

  useEffect(() => {
    return api.watch({ hostKey, workspaceId, sessionId }, environment, {
      next: (value) => setState({ status: "ready", value, environment }),
      end: (error) => {
        if (error === null || away.current) return;
        setState((last) => (last.status === "ready" ? last : { status: "failed", error }));
      },
    });
  }, [api, hostKey, workspaceId, sessionId, environment, epoch]);

  return state;
};

/** The checkout's Requests environments; none while they load or when Requests can't say. */
export const useEnvironments = (at: ExposureAt): ReadonlyArray<string> => {
  const api = useExposureApi();
  const { epoch } = useHostConnection(at.hostKey);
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
