/**
 * Keeps every connected Host's idle compaction setting equal to the user's (Settings →
 * Sessions, ENG-562): one setting for all Hosts, kept here and written to each when it changes
 * and when a Host connects. It reads the Host's copy first and writes only when it differs.
 */
import { useEffect } from "react";
import type { IdleCompactionPref } from "../../../shared/contract.ts";
import { useApp } from "../../shell/hooks.ts";
import { polaris } from "../bridge.ts";
import { hostPublisher } from "./hostPublisher.ts";
import { useSettings } from "./store.ts";

const sameSetting = (host: IdleCompactionPref, user: IdleCompactionPref) =>
  host.enabled === user.enabled && host.minTokens === user.minTokens;

const syncHost = async (hostKey: string, user: IdleCompactionPref): Promise<boolean> => {
  const current = await polaris().request("sessions.idleCompaction", { hostKey });

  if (current.ok && sameSetting(current.value, user)) return true;
  const set = await polaris().request("sessions.setIdleCompaction", { hostKey, settings: user });

  return set.ok;
};

const publisher = hostPublisher(syncHost);

/** Forgets what was written, so a test starts from no Host. */
export const resetIdleCompactionSync = publisher.reset;

/** Mounted once in the app; idle unless the user's setting or the connected Hosts change. */
export const IdleCompactionPublisher = () => {
  const hosts = useApp((s) => s.hosts);
  const user = useSettings((s) => s.sessions.idleCompaction);
  // Empty until main has answered: the setting before that is the built-in one, not the user's.
  const loaded = useSettings((s) => s.version !== "");

  useEffect(() => {
    if (!loaded) return;

    for (const host of hosts) {
      if (host.status.state !== "connected") continue;

      if (!host.status.capabilities.includes("sessions.idle-compaction")) continue;
      publisher.publish(host.key, host.status.epoch, user);
    }
  }, [hosts, user, loaded]);

  return null;
};
