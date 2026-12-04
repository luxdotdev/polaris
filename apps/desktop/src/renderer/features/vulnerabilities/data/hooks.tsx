/**
 * The hooks the view reads through, over whichever `VulnerabilitiesApi` the nearest
 * `VulnerabilitiesLayer` provides: the live IPC one by default, fixtures in previews and tests.
 */
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import type { IpcError } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";
import {
  EMPTY_BOOK,
  foldFeed,
  type VulnerabilitiesAt,
  type VulnerabilityBook,
} from "../model/feed.ts";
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

export type Loaded<A> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: A }
  | { readonly status: "failed"; readonly error: IpcError };

const LOADING = { status: "loading" } as const;

/**
 * The Workspace's Vulnerabilities and Sweeps, live. The watch ends with the connection and opens
 * again on each new epoch; one that fails while the Host is away keeps what it had.
 */
export const useVulnerabilityBook = (at: VulnerabilitiesAt): Loaded<VulnerabilityBook> => {
  const api = useVulnerabilitiesApi();
  const host = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.status);
  const epoch = host?.epoch ?? 0;
  const away = useRef(host?.state !== "connected");
  const [state, setState] = useState<Loaded<VulnerabilityBook>>(LOADING);
  const { hostKey, workspaceId } = at;

  useEffect(() => {
    away.current = host?.state !== "connected";
  }, [host?.state]);

  useEffect(() => {
    let book = EMPTY_BOOK;

    return api.watch(
      { hostKey, workspaceId },
      {
        next: (item) => {
          book = foldFeed(book, item);
          setState({ status: "ready", value: book });
        },
        end: (error) => {
          if (error !== null && !away.current) setState({ status: "failed", error });
        },
      }
    );
  }, [api, hostKey, workspaceId, epoch]);

  return state;
};
