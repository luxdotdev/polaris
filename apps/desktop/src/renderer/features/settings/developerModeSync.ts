/**
 * Keeps every connected Host's Developer Mode equal to the user's (Settings → About, ENG-709):
 * one setting for all Hosts, written when it differs. Polaris Dev never writes it; its main
 * process holds a lease on each Host instead, and this only reads each Host's state.
 */
import { DEVELOPER_MODE_CAPABILITY, type WorkspaceId } from "@polaris/protocol";
import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { useApp } from "../../shell/hooks.ts";
import { hasClientCapability, polaris } from "../bridge.ts";
import { showRefusal } from "../session/dispatch.ts";
import { hostPublisher } from "./hostPublisher.ts";
import type { HostDeveloperMode } from "./model/developerMode.ts";
import { useSettings } from "./store.ts";

/** Each Host's Developer Mode, by Host key, for About to show. */
export const developerModes = createStore<Readonly<Record<string, HostDeveloperMode>>>(() => ({}));

export const useDeveloperModes = () => useStore(developerModes, (s) => s);

/** Developer Mode as the user has it: the setting, or always on in Polaris Dev. */
export const useDeveloperModeOn = (): boolean =>
  useSettings((s) => s.developmentBuild || s.sessions.developerMode);

const mark = (hostKey: string, state: HostDeveloperMode) =>
  developerModes.setState((s) => ({ ...s, [hostKey]: state }));

/** Reads the Host's Developer Mode, and writes `wanted` when it is given and differs. */
export const syncHostDeveloperMode = async (
  hostKey: string,
  wanted: boolean | null
): Promise<boolean> => {
  const current = await polaris().request("developerMode.get", { hostKey });

  if (!current.ok) {
    mark(hostKey, { kind: "failed" });

    return false;
  }

  if (wanted === null || current.value.stored === wanted) {
    mark(hostKey, { kind: "mode", mode: current.value });

    return true;
  }

  const set = await polaris().request("developerMode.set", { hostKey, enabled: wanted });
  mark(hostKey, set.ok ? { kind: "mode", mode: set.value } : { kind: "failed" });

  return set.ok;
};

const publisher = hostPublisher(syncHostDeveloperMode);

/** Forgets what was asked, so a test starts from no Host. */
export const resetDeveloperModeSync = () => {
  publisher.reset();
  developerModes.setState({}, true);
};

/** Chooses the Host's Polaris Workspace; null goes back to its git remote, `off` to none. */
export const setPolarisWorkspace = async (
  hostKey: string,
  choice: { readonly workspaceId: WorkspaceId | null; readonly off?: true }
) => {
  const set = await polaris().request("developerMode.setWorkspace", { hostKey, ...choice });

  if (set.ok) mark(hostKey, { kind: "mode", mode: set.value });
  else showRefusal("Couldn't change the Polaris workspace", set.error, hostKey);
};

/** Mounted once in the app; idle unless the setting or the connected Hosts change. */
export const DeveloperModePublisher = () => {
  const hosts = useApp((s) => s.hosts);
  const enabled = useSettings((s) => s.sessions.developerMode);
  const developmentBuild = useSettings((s) => s.developmentBuild);
  // Empty until main has answered: the setting before that is the built-in one, not the user's.
  const loaded = useSettings((s) => s.version !== "");

  useEffect(() => {
    if (!loaded) return;
    // The Web App only reads each Host's mode; only the Desktop App sets it (ENG-1705).
    const wanted = developmentBuild || !hasClientCapability("localHostRpcs") ? null : enabled;

    for (const host of hosts) {
      if (host.status.state !== "connected") continue;

      if (!host.status.capabilities.includes(DEVELOPER_MODE_CAPABILITY)) {
        mark(host.key, { kind: "older-daemon" });
        continue;
      }

      publisher.publish(host.key, host.status.epoch, wanted);
    }
  }, [hosts, enabled, developmentBuild, loaded]);

  return null;
};
