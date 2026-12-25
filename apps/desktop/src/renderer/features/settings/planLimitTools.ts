/**
 * Each Host's `usage.planLimitTools` for the Usage page, read when the page opens, on each
 * connection and when the window is focused. An older Host is never asked.
 */
import { PLAN_LIMIT_TOOLS_CAPABILITY } from "@polaris/protocol";
import { useEffect } from "react";
import { useStore } from "zustand";
import type { HostView } from "../../../shared/api.ts";
import { polaris } from "../bridge.ts";
import { showRefusal } from "../session/dispatch.ts";
import {
  createHostSettings,
  entryRefused,
  entryStart,
  type HostSettingsEntry,
  settingsViewOf,
} from "./hostSettings.ts";
import { type PlanLimitTools, type ToolsRow, toolsRowOf } from "./model/planLimitTools.ts";

interface Change {
  readonly key: "planLimitTools";
  readonly value: boolean;
}

export const planLimitTools = createHostSettings<PlanLimitTools, Change>({
  read: async (hostKey) => {
    const result = await polaris().request("usage.planLimitTools", { hostKey });

    return result.ok ? { ok: true, value: { settings: { planLimitTools: result.value } } } : result;
  },
  change: async (hostKey, { value }) =>
    polaris().request("usage.setPlanLimitTools", { hostKey, enabled: value }),
});

const TOO_OLD: HostSettingsEntry<PlanLimitTools, Change> = entryRefused(
  "Plan limit checks need a newer daemon on this host"
);

const supports = (host: HostView) =>
  host.status.capabilities.some((c) => c === PLAN_LIMIT_TOOLS_CAPABILITY);

export const setPlanLimitTools = async (host: string, label: string, on: boolean) => {
  const refusal = await planLimitTools.change(host, { key: "planLimitTools", value: on });

  if (refusal !== null) showRefusal(`Couldn't save on ${label}`, refusal);
};

/** What each Host's row shows, by Host key. */
export const usePlanLimitTools = (
  hosts: ReadonlyArray<HostView>
): Readonly<Record<string, ToolsRow>> => {
  const entries = useStore(planLimitTools.store, (s) => s);

  // A reconnect changes the epoch, so the Host is read again.
  const readable = hosts
    .flatMap((h) =>
      h.status.state === "connected" && supports(h) ? [`${h.status.epoch}\u0000${h.key}`] : []
    )
    .join("\u0001");

  useEffect(() => {
    if (readable === "") return undefined;
    const keys = readable.split("\u0001").map((at) => at.slice(at.indexOf("\u0000") + 1));

    const read = () => {
      for (const key of keys) void planLimitTools.read(key);
    };

    read();
    window.addEventListener("focus", read);

    return () => window.removeEventListener("focus", read);
  }, [readable]);

  return Object.fromEntries(
    hosts.map((h) => {
      const entry = supports(h)
        ? (entries[h.key] ?? entryStart<PlanLimitTools, Change>())
        : TOO_OLD;

      return [h.key, toolsRowOf(settingsViewOf(entry, h.status.state))];
    })
  );
};
