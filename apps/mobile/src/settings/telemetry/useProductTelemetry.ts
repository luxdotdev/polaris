/**
 * The Product telemetry setting and each Host's status as React state. The setting is each Host's;
 * a choice is applied to every connected Host and re-read everywhere on the phone.
 */
import * as SecureStore from "expo-secure-store";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import type { TelemetryAction } from "./actions.ts";
import { createTelemetryConsent } from "./consent.ts";
import { devTelemetry, useDevTelemetry } from "./dev.ts";
import {
  createTelemetrySetting,
  hostRowsOf,
  type HostTelemetryRow,
  type TelemetryHost,
} from "./setting.ts";
import { type SettingView, settingViewOf } from "./settingMachine.ts";
import type { SettingHost } from "./source.ts";

export type { HostTelemetryRow, TelemetryHost } from "./setting.ts";

const INTENT_KEY = "polaris.telemetry.off-intent";

const setting = createTelemetrySetting(
  createTelemetryConsent({
    load: () => SecureStore.getItemAsync(INTENT_KEY),
    save: (value) => SecureStore.setItemAsync(INTENT_KEY, value),
  })
);

const useSettingSnapshot = () => useSyncExternalStore(setting.subscribe, setting.get);

/** The owner's own Hosts, connected now: a Teammate's shared Host doesn't carry this setting. */
const reachable = (hosts: ReadonlyArray<TelemetryHost>) =>
  hosts.filter((h) => h.connection.teammate === null && h.status.state === "connected");

const keyOf = (hosts: ReadonlyArray<TelemetryHost>) =>
  hosts.map((h) => `${h.connection.hostId}:${h.status.epoch}`).join(",");

const settingHosts = (hosts: ReadonlyArray<TelemetryHost>): ReadonlyArray<SettingHost> =>
  hosts.map(({ connection }) => ({ hostId: connection.hostId, run: connection.run }));

export interface TelemetrySetting extends SettingView {
  /** Applies `action` to each of the owner's connected Hosts' latest value, one choice at a time. */
  readonly act: (action: TelemetryAction) => void;
  /** Reads every Host's setting again, after a failure. */
  readonly retry: () => void;
}

/** The setting across `hosts`: pass every followed Host, even where only one shows a notice. */
export const useTelemetrySetting = (hosts: ReadonlyArray<TelemetryHost>): TelemetrySetting => {
  const dev = useDevTelemetry();
  const live = reachable(hosts);
  const key = keyOf(live);
  const snapshot = useSettingSnapshot();
  const follow = useEffectEvent(() => setting.follow(settingHosts(live), key));

  useEffect(() => {
    follow();
  }, [key]);

  if (dev !== null)
    return {
      access: dev.access,
      saving: false,
      saveFailed: false,
      act: (action) => void devTelemetry.act(action),
      retry: () => undefined,
    };

  return { ...settingViewOf(snapshot), act: setting.act, retry: setting.retry };
};

/** Each Host's row, in the order given, from the same read as the switches. */
export const useHostTelemetry = (
  hosts: ReadonlyArray<TelemetryHost>
): ReadonlyArray<HostTelemetryRow> => {
  const dev = useDevTelemetry();
  const { statuses } = useSettingSnapshot().context;

  if (dev !== null) return dev.hosts;

  return hostRowsOf(hosts, statuses);
};
