/**
 * Product telemetry consent on each Host (ADR 0142): the Daemon's `productTelemetry` Host Setting
 * is the truth there. A user action writes just itself to every connected Host's latest value; on
 * connect, this app only reconciles (`consent.ts`), never re-enabling or overriding a Host's choice.
 */
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  PRODUCT_TELEMETRY_CAPABILITY,
  ProductTelemetrySettings,
} from "@polaris/protocol";
import { Option, Schema } from "effect";
import { useCallback, useEffect } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { useUpdates } from "../updates/store.ts";
import { saveProductTelemetry, settingsStore, useSettings } from "../store.ts";
import { applyAction, type ConsentAction, hostTiers, reconcile, sameSettings } from "./consent.ts";
import { loadClientTelemetry, loadHostTelemetry } from "./data.ts";
import { effectiveTiers } from "./model.ts";

const decode = Schema.decodeUnknownOption(ProductTelemetrySettings);

const writable = (host: HostView) =>
  host.status.state === "connected" &&
  host.status.capabilities.includes(PRODUCT_TELEMETRY_CAPABILITY);

/**
 * The Host's setting and status now, or null when the setting couldn't be read: nothing is
 * written then. Only a Host with no stored setting reads as the default.
 */
const readHost = async (hostKey: string) => {
  const [setting, status] = await Promise.all([
    polaris().request("telemetry.hostSetting", { hostKey }),
    polaris().request("telemetry.status", { hostKey }),
  ]);

  const unset = setting.ok ? setting.value === null : setting.error.code === "NotFound";
  const stored = setting.ok ? decode(setting.value) : Option.none();

  if (Option.isNone(stored) && !unset) return null;

  return {
    value: Option.getOrElse(stored, () => DEFAULT_PRODUCT_TELEMETRY_SETTINGS),
    status: status.ok ? status.value : null,
  };
};

/** Writes `next` unless it is what the Host holds; re-reads the page's status once it lands. */
const write = async (
  hostKey: string,
  current: ProductTelemetrySettings,
  next: ProductTelemetrySettings | null
): Promise<boolean> => {
  if (next === null || sameSettings(current, next)) return true;
  const set = await polaris().request("telemetry.setHostSetting", { hostKey, value: next });

  if (set.ok) void loadHostTelemetry(hostKey);

  return set.ok;
};

/** Applies one user action to a Host's latest value; false when it couldn't be written. */
export const applyToHost = async (hostKey: string, action: ConsentAction): Promise<boolean> => {
  const read = await readHost(hostKey);

  if (read === null) return false;
  const { value, status } = read;

  return write(hostKey, value, applyAction(value, hostTiers(value, status), action));
};

/** Brings a Host that just connected in line with this app's choice, within `reconcile`'s limits. */
export const reconcileHost = async (
  hostKey: string,
  desktop: ProductTelemetrySettings
): Promise<boolean> => {
  const read = await readHost(hostKey);

  // An unreadable setting or status is tried again rather than guessed at.
  if (read === null || read.status === null) return false;

  return write(hostKey, read.value, reconcile(read.value, read.status, desktop));
};

/** A user action: saved as this app's choice, then applied to every connected Host. */
export const useConsentAction = () => {
  const hosts = useApp((s) => s.hosts);
  const channel = useUpdates((s) => s.view?.channel ?? "stable");

  return useCallback(
    async (action: ConsentAction) => {
      const save = async () => {
        const current = settingsStore.getState().productTelemetry;
        const next = applyAction(current, effectiveTiers(current, channel), action);

        if (sameSettings(current, next)) return;

        if ((await saveProductTelemetry(() => next)) === null) void loadClientTelemetry();
      };

      await Promise.all([
        save(),
        ...hosts.filter(writable).map((host) => applyToHost(host.key, action)),
      ]);
    },
    [hosts, channel]
  );
};

/** Each Host connection already reconciled, so a re-render doesn't read it again. */
const reconciled = new Set<string>();

/** Test only: forget what was reconciled. */
export const resetPushed = () => reconciled.clear();

/** Mounted once in the app; idle unless a Host connects. */
export const ProductTelemetryPublisher = () => {
  const hosts = useApp((s) => s.hosts);
  // Empty until main has answered: the choice before that is the built-in one, not the user's.
  const loaded = useSettings((s) => s.version !== "");

  useEffect(() => {
    if (!loaded) return;

    for (const host of hosts) {
      if (!writable(host)) continue;
      const key = `${host.key}\u0000${host.status.epoch}`;

      if (reconciled.has(key)) continue;
      reconciled.add(key);
      // Tried again when the Hosts next change.
      void reconcileHost(host.key, settingsStore.getState().productTelemetry).then(
        (ok) => ok || reconciled.delete(key)
      );
    }
  }, [hosts, loaded]);

  return null;
};
