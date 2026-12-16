/**
 * The Product telemetry setting and each Host's status as React state. The setting is each Host's;
 * a choice is applied to every connected Host and re-read everywhere on the phone.
 */
import { PRODUCT_TELEMETRY_CAPABILITY } from "@polaris/protocol";
import * as SecureStore from "expo-secure-store";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import type { HostConnection, HostStatus } from "../../runtime/hostConnection.ts";
import { devTelemetry, useDevTelemetry } from "./dev.ts";
import type { HostTelemetry, SettingAccess } from "./model.ts";
import { afterWrite, applyAction, type TelemetryAction } from "./actions.ts";
import { createTelemetryConsent } from "./consent.ts";
import { readHostTelemetry, type SettingHost } from "./source.ts";

export interface TelemetryHost {
  readonly connection: HostConnection;
  readonly status: HostStatus;
}

/** Bumped after every write, so each reader on the phone reads the setting again. */
let revision = 0;

const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

const changed = () => {
  revision += 1;

  for (const listener of listeners) listener();
};

const INTENT_KEY = "polaris.telemetry.off-intent";

const consent = createTelemetryConsent({
  load: () => SecureStore.getItemAsync(INTENT_KEY),
  save: (value) => SecureStore.setItemAsync(INTENT_KEY, value),
});

/** The owner's own Hosts, connected now: a Teammate's shared Host doesn't carry this setting. */
const reachable = (hosts: ReadonlyArray<TelemetryHost>) =>
  hosts.filter((h) => h.connection.teammate === null && h.status.state === "connected");

const keyOf = (hosts: ReadonlyArray<TelemetryHost>) =>
  hosts.map((h) => `${h.connection.hostId}:${h.status.epoch}`).join(",");

const settingHosts = (hosts: ReadonlyArray<TelemetryHost>): ReadonlyArray<SettingHost> =>
  hosts.map(({ connection }) => ({ hostId: connection.hostId, run: connection.run }));

/** The page shows the choice at once; each Host's own answer follows the write. */
const optimistic = (access: SettingAccess, action: TelemetryAction): SettingAccess =>
  access.kind === "ready"
    ? {
        kind: "ready",
        hosts: access.hosts.map((host) => {
          const next = applyAction(host, action);

          return next === null ? host : afterWrite(host, next);
        }),
      }
    : access;

export interface TelemetrySetting {
  readonly access: SettingAccess;
  /** Applies `action` to each of the owner's connected Hosts' latest value. */
  readonly act: (action: TelemetryAction) => Promise<void>;
  /** Reads every Host's setting again, after a failure. */
  readonly retry: () => void;
}

/** The setting across `hosts`: pass every followed Host, even where only one shows a notice. */
export const useTelemetrySetting = (hosts: ReadonlyArray<TelemetryHost>): TelemetrySetting => {
  const dev = useDevTelemetry();
  const live = reachable(hosts);
  const key = keyOf(live);
  const seen = useSyncExternalStore(subscribe, () => revision);
  const [access, setAccess] = useState<SettingAccess>({ kind: "loading" });
  const read = useEffectEvent(() => consent.read(settingHosts(live)));

  useEffect(() => {
    let current = true;

    void read().then((next) => {
      if (current) setAccess(next);
    });

    return () => {
      current = false;
    };
  }, [key, seen]);

  const act: TelemetrySetting["act"] = async (action) => {
    setAccess((now) => optimistic(now, action));
    await consent.act(settingHosts(live), action);
    changed();
  };

  if (dev !== null) return { access: dev.access, act: devTelemetry.act, retry: () => undefined };

  return { access, act, retry: changed };
};

export interface HostTelemetryRow {
  readonly hostId: string;
  readonly name: string;
  readonly telemetry: HostTelemetry;
}

/** Each Host's row, in the order given; away and older Hosts say so without a call. */
export const useHostTelemetry = (
  hosts: ReadonlyArray<TelemetryHost>
): ReadonlyArray<HostTelemetryRow> => {
  const dev = useDevTelemetry();
  const own = hosts.filter((h) => h.connection.teammate === null);
  const [answers, setAnswers] = useState<Readonly<Record<string, HostTelemetry>>>({});
  const key = keyOf(reachable(own));
  const seen = useSyncExternalStore(subscribe, () => revision);
  const asked = useEffectEvent(() => reachable(own));

  useEffect(() => {
    let current = true;

    for (const host of asked()) {
      if (!host.status.capabilities.includes(PRODUCT_TELEMETRY_CAPABILITY)) continue;
      void host.connection
        .run((client) => readHostTelemetry(client))
        .then((telemetry) => {
          if (current) setAnswers((s) => ({ ...s, [host.connection.hostId]: telemetry }));
        })
        .catch(() => undefined);
    }

    return () => {
      current = false;
    };
  }, [key, seen]);

  if (dev !== null) return dev.hosts;

  return own.map(({ connection, status }) => ({
    hostId: connection.hostId,
    name: status.host?.hostname ?? connection.name,
    telemetry: telemetryOf(status, answers[connection.hostId]),
  }));
};

const telemetryOf = (status: HostStatus, answer: HostTelemetry | undefined): HostTelemetry => {
  if (status.state !== "connected") return { kind: "away", state: status.state };

  if (!status.capabilities.includes(PRODUCT_TELEMETRY_CAPABILITY)) return { kind: "unsupported" };

  return answer ?? { kind: "loading" };
};
