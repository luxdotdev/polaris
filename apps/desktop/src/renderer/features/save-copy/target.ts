/** Whether an entry on a Host offers "Save a copy", and the request that starts it. */
import { useMemo } from "react";
import { clientCopy } from "../../../shared/clientCopy.ts";
import type { HostView } from "../../../shared/api.ts";
import { useApp } from "../../shell/hooks.ts";
import { hasClientCapability } from "../bridge.ts";
import { canSaveKind, isRemoteKind, suggestedNameOf } from "./model.ts";
import { saveCopy } from "./store.ts";

export type SaveEntry = "file" | "folder";

/** "Save a copy to this Mac…" (rule/ellipsis-means-input: the save panel asks where). */
export const saveCopyLabel = (): string => `Save a copy to ${clientCopy().machine}…`;

/** The Host's `files.saveCopy` id when it can save `entry` here; null on this machine. */
export const saveableHost = (host: HostView | undefined, entry: SaveEntry) => {
  if (!hasClientCapability("fileDialogs")) return null;
  const info = host?.status.host;

  if (host === undefined || info === null || info === undefined) return null;

  if (!isRemoteKind(host.kind)) return null;

  return canSaveKind(entry, host.status.capabilities) ? info.hostId : null;
};

export type StartSave = () => void;

/** Starts the save, or null when this entry can't be saved from its Host. */
export const startSaveFor = (
  host: HostView | undefined,
  path: string,
  entry: SaveEntry
): StartSave | null => {
  const hostId = saveableHost(host, entry);

  if (hostId === null) return null;

  return () =>
    void saveCopy({ hostId, path, kind: entry, suggestedName: suggestedNameOf(path, entry) });
};

/** The Host's view by key, for components. */
export const useHostView = (hostKey: string): HostView | undefined =>
  useApp((s) => s.hosts.find((h) => h.key === hostKey));

/** Stable while the Host's view and the path hold, so it can sit in effect dependencies. */
export const useStartSave = (
  hostKey: string,
  path: string | null,
  entry: SaveEntry
): StartSave | null => {
  const host = useHostView(hostKey);

  return useMemo(
    () => (path === null ? null : startSaveFor(host, path, entry)),
    [host, path, entry]
  );
};
