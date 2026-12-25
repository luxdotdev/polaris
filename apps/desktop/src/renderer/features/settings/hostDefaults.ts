/**
 * Each Host's own Constellation defaults (ENG-1724), read from its Daemon when shown and changed
 * one setting at a time. Kept outside the page, so a save outlives it. Nothing is written until
 * the user changes a setting, and no Host's value reaches another.
 */
import type { ConnectionState } from "@polaris/protocol";
import { RefusableView } from "@polaris/view-state";
import { useEffect } from "react";
import { Option } from "effect";
import { useStore } from "zustand";
import type { HostView, IpcError } from "../../../shared/api.ts";
import { polaris } from "../bridge.ts";
import {
  createHostSettings,
  entryRefused,
  entryStart,
  type HostSettingsClient,
  type HostSettingsEntry,
  settingsViewOf,
} from "./hostSettings.ts";
import type { DefaultChange, HostDefaults } from "./model/constellationDefaults.ts";

export type HostDefaultsClient = HostSettingsClient<HostDefaults, DefaultChange>;

const ipcClient: HostDefaultsClient = {
  read: async (hostKey) => polaris().request("constellation.defaults.get", { hostKey }),
  change: async (hostKey, change) =>
    polaris().request("constellation.defaults.change", { hostKey, change }),
};

type Entry = HostSettingsEntry<HostDefaults, DefaultChange>;

/** One Host's defaults as the page shows them. */
export type HostDefaultsView = RefusableView<HostDefaults, IpcError>;

export const defaultsViewOf: (
  entry: Entry,
  connection: ConnectionState | undefined
) => HostDefaultsView = settingsViewOf;

/** The defaults on show: what the Host holds, or held when it went away. */
export const shownDefaults = (view: HostDefaultsView): Option.Option<HostDefaults> =>
  RefusableView.$match(view, {
    Loading: () => Option.none(),
    Empty: () => Option.none(),
    Ready: ({ value }) => Option.some(value),
    Failed: () => Option.none(),
    Refused: () => Option.none(),
    Away: ({ last }) => last,
  });

export const createHostDefaults = (client: HostDefaultsClient) =>
  createHostSettings<HostDefaults, DefaultChange>(client);

export const hostDefaults = createHostDefaults(ipcClient);

const TOO_OLD: Entry = entryRefused("Constellation defaults need a newer daemon on this host");

/** The Host's defaults, read when shown, on each connection and when the window is focused. */
export const useHostDefaults = (host: HostView | undefined): HostDefaultsView => {
  const key = host?.key;
  const state = host?.status.state;
  const epoch = host?.status.epoch;
  const supported = host?.status.capabilities.includes("constellation.defaults") === true;
  const entry = useStore(hostDefaults.store, (s) => (key === undefined ? undefined : s[key]));
  const readable = state === "connected" && supported ? key : undefined;

  useEffect(() => {
    if (readable === undefined) return undefined;
    // An agent or the `polaris` command may have changed them since.
    const read = () => void hostDefaults.read(readable);

    read();
    window.addEventListener("focus", read);

    return () => window.removeEventListener("focus", read);
  }, [readable, epoch]);

  return defaultsViewOf(supported ? (entry ?? entryStart()) : TOO_OLD, state);
};
