/**
 * Keeps every connected Host's `schedules.timeReader` equal to the user's choice (Settings →
 * Sessions, ENG-1512): read first, written when it differs, on change and on each connection.
 * Hosts without `schedules` are skipped.
 */
import { SCHEDULES_CAPABILITY, ScheduleTimeReaderSetting } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { useEffect } from "react";
import type { RoleDefault } from "../../../shared/contract.ts";
import { useApp } from "../../shell/hooks.ts";
import { polaris } from "../bridge.ts";
import { useSettings } from "./store.ts";

/** What was last written per Host and connection, so a re-render doesn't write again. */
const written = new Map<string, string>();

type Reader = RoleDefault | null;

const same = (host: Reader, user: Reader) =>
  host === null || user === null
    ? host === user
    : host.harness === user.harness && host.model === user.model && host.effort === user.effort;

/** True when the Host holds `user` afterwards. */
export const syncHostTimeReader = async (hostKey: string, user: Reader): Promise<boolean> => {
  const current = await polaris().request("schedules.hostSettings", { hostKey });

  if (current.ok && same(current.value.timeReader, user)) return true;

  const choice = Schema.decodeUnknownOption(ScheduleTimeReaderSetting)(user);

  if (Option.isNone(choice)) return false;
  const set = await polaris().request("schedules.setTimeReader", { hostKey, choice: choice.value });

  return set.ok;
};

/** Mounted once in the app; idle unless the user's choice or the connected Hosts change. */
export const ScheduleTimeReaderPublisher = () => {
  const hosts = useApp((s) => s.hosts);
  const user = useSettings((s) => s.sessions.scheduleTimeReader);
  // Empty until main has answered: the setting before that is the built-in one, not the user's.
  const loaded = useSettings((s) => s.version !== "");

  useEffect(() => {
    if (!loaded) return;
    const wanted = JSON.stringify(user);

    for (const host of hosts) {
      if (host.status.state !== "connected") continue;

      if (!host.status.capabilities.includes(SCHEDULES_CAPABILITY)) continue;
      const key = `${host.key}\u0000${host.status.epoch}`;

      if (written.get(key) === wanted) continue;
      written.set(key, wanted);
      // Tried again on the next change or connection.
      void syncHostTimeReader(host.key, user).then((ok) => ok || written.delete(key));
    }
  }, [hosts, user, loaded]);

  return null;
};

/** Forgets what was written, so a test starts from no Host. */
export const resetScheduleTimeReaderSync = () => written.clear();
