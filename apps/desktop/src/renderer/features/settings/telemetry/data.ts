/**
 * Each Host's Product telemetry for Settings → Product telemetry (ENG-1384): asked when the page
 * opens and again as a Host connects; nothing is polled.
 */
import { PRODUCT_TELEMETRY_CAPABILITY } from "@polaris/protocol";
import { useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import { clientCopy } from "../../../../shared/clientCopy.ts";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import type { HostTelemetry, TelemetryHost } from "./model.ts";

const store = createStore<Readonly<Record<string, HostTelemetry>>>(() => ({}));

const mark = (hostKey: string, telemetry: HostTelemetry) =>
  store.setState((s) => ({ ...s, [hostKey]: telemetry }));

/** Reads one Host's status, last report and Installation IDs; the first failure names the state. */
export const loadHostTelemetry = async (hostKey: string) => {
  const api = polaris();

  const [status, lastReport, ids] = await Promise.all([
    api.request("telemetry.status", { hostKey }),
    api.request("telemetry.lastReport", { hostKey }),
    api.request("telemetry.installationIds", { hostKey }),
  ]);

  if (!status.ok) return mark(hostKey, { kind: "failed", message: status.error.message });

  if (!lastReport.ok) return mark(hostKey, { kind: "failed", message: lastReport.error.message });

  if (!ids.ok) return mark(hostKey, { kind: "failed", message: ids.error.message });

  mark(hostKey, {
    kind: "ready",
    status: status.value,
    lastReport: lastReport.value,
    ids: ids.value.ids,
  });
};

/** This app's own row: its Reports and Installation ID, not any Host's (ADR 0142). */
export const CLIENT_KEY = "\u0000client";

/** Reads this app's own status, last report and Installation ID from main. */
export const loadClientTelemetry = async () => {
  const api = polaris();

  const [status, lastReport, ids] = await Promise.all([
    api.request("telemetry.client.status", {}),
    api.request("telemetry.client.lastReport", {}),
    api.request("telemetry.client.installationIds", {}),
  ]);

  if (!status.ok) return mark(CLIENT_KEY, { kind: "failed", message: status.error.message });

  if (!lastReport.ok)
    return mark(CLIENT_KEY, { kind: "failed", message: lastReport.error.message });

  if (!ids.ok) return mark(CLIENT_KEY, { kind: "failed", message: ids.error.message });

  mark(CLIENT_KEY, {
    kind: "ready",
    status: status.value,
    lastReport: lastReport.value,
    ids: ids.value.ids,
  });
};

/** Asks one row's status again, keeping what else the page knows of it. */
const reloadStatus = async (hostKey: string) => {
  const status = await (hostKey === CLIENT_KEY
    ? polaris().request("telemetry.client.status", {})
    : polaris().request("telemetry.status", { hostKey }));

  const current = store.getState()[hostKey];

  if (status.ok && current?.kind === "ready") mark(hostKey, { ...current, status: status.value });
};

const resetOne = (hostKey: string) =>
  hostKey === CLIENT_KEY
    ? polaris().request("telemetry.client.resetInstallationIds", {})
    : polaris().request("telemetry.resetInstallationIds", { hostKey });

/** New Installation IDs on each Host; an error message per Host that refused, else none. */
export const resetInstallationIds = async (
  hosts: ReadonlyArray<TelemetryHost>
): Promise<ReadonlyArray<string>> => {
  const results = await Promise.all(
    hosts.map(async (host) => {
      const reset = await resetOne(host.key);

      const current = store.getState()[host.key];

      if (!reset.ok) return `${host.name}: ${reset.error.message}`;

      if (current?.kind === "ready") mark(host.key, { ...current, ids: reset.value.ids });
      void reloadStatus(host.key);

      return null;
    })
  );

  return results.filter((r) => r !== null);
};

const connectedWith = (host: HostView) =>
  host.status.state === "connected" &&
  host.status.capabilities.includes(PRODUCT_TELEMETRY_CAPABILITY);

/** What each Host was last asked on, so a re-render doesn't ask again. */
const asked = new Map<string, string>();

/** Asks each Host whose Connection State changed since it was last asked. */
const askHosts = (hosts: ReadonlyArray<HostView>) => {
  for (const host of hosts) {
    const key = `${host.status.state}\u0000${host.status.epoch}`;

    if (asked.get(host.key) === key) continue;
    asked.set(host.key, key);

    if (host.status.state !== "connected") mark(host.key, { kind: host.status.state });
    else if (!connectedWith(host)) mark(host.key, { kind: "older-daemon" });
    else {
      mark(host.key, { kind: "loading" });
      void loadHostTelemetry(host.key);
    }
  }
};

/** The user's Hosts with what each says, asked when the page opens and as each reconnects. */
export const useTelemetryHosts = (): ReadonlyArray<TelemetryHost> => {
  const hosts = useApp((s) => s.hosts);
  const answers = useStore(store, (s) => s);

  useEffect(() => {
    asked.clear();
    void loadClientTelemetry();
  }, []);

  useEffect(() => {
    askHosts(hosts);
  }, [hosts]);

  return useMemo(
    () =>
      hosts.map((h): TelemetryHost => ({
        key: h.key,
        name: h.label,
        colour: h.colour ?? "var(--color-text-faint)",
        telemetry: answers[h.key] ?? { kind: "loading" },
      })),
    [hosts, answers]
  );
};

/** This app, as a row of its own: "This Mac · app" (process kind `client`). */
export const useClientTelemetry = (): TelemetryHost => {
  const telemetry = useStore(store, (s) => s[CLIENT_KEY]);

  return useMemo(
    () => ({
      key: CLIENT_KEY,
      name: clientCopy().localHost,
      colour: "var(--color-text-faint)",
      app: true,
      telemetry: telemetry ?? { kind: "loading" },
    }),
    [telemetry]
  );
};
