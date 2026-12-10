/**
 * Keeps every connected Host's Constellation defaults equal to the user's (Settings →
 * Constellations): when the user changes them, and when a Host connects. It reads the Host's
 * copy first and writes only when it differs, keeping the Host's other settings.
 */
import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { ConstellationDefaults } from "../../../shared/contract.ts";
import { useApp } from "../../shell/hooks.ts";
import { polaris } from "../bridge.ts";
import { hostPublisher } from "./hostPublisher.ts";
import { type HostSync, inSync, withUserDefaults } from "./model/constellationDefaults.ts";
import { useSettings } from "./store.ts";

/** Each Host's copy, by Host key, for Settings to show. */
export const defaultsSync = createStore<Readonly<Record<string, HostSync>>>(() => ({}));

export const useDefaultsSync = () => useStore(defaultsSync, (s) => s);

const mark = (hostKey: string, sync: HostSync) =>
  defaultsSync.setState((s) => ({ ...s, [hostKey]: sync }));

const syncHost = async (hostKey: string, user: ConstellationDefaults): Promise<boolean> => {
  mark(hostKey, "saving");
  const current = await polaris().request("constellation.defaults.get", { hostKey });

  if (!current.ok) {
    mark(hostKey, "failed");

    return false;
  }

  if (inSync(current.value.settings, user)) {
    mark(hostKey, "saved");

    return true;
  }

  const settings = withUserDefaults(current.value.settings, user);
  const set = await polaris().request("constellation.defaults.set", { hostKey, settings });

  mark(hostKey, set.ok ? "saved" : "failed");

  return set.ok;
};

const publisher = hostPublisher(syncHost);

/** Forgets what was written, so a test starts from no Host. */
export const resetDefaultsSync = () => {
  publisher.reset();
  defaultsSync.setState({}, true);
};

/** Mounted once in the app; idle unless the user's defaults or the connected Hosts change. */
export const ConstellationDefaultsPublisher = () => {
  const hosts = useApp((s) => s.hosts);
  const user = useSettings((s) => s.sessions.constellationDefaults);
  // Empty until main has answered: the defaults before that are the built-in ones, not the user's.
  const loaded = useSettings((s) => s.version !== "");

  useEffect(() => {
    if (!loaded) return;

    for (const host of hosts) {
      if (host.status.state !== "connected") continue;

      if (!host.status.capabilities.includes("constellation.defaults")) {
        mark(host.key, "older-daemon");
        continue;
      }

      publisher.publish(host.key, host.status.epoch, user);
    }
  }, [hosts, user, loaded]);

  return null;
};
