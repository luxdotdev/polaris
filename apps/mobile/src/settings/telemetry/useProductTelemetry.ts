/**
 * The Product telemetry setting and each Host's status as React state. The setting is each Host's;
 * a change goes to every connected Host and re-reads it everywhere on the phone.
 */
import { PRODUCT_TELEMETRY_CAPABILITY, type ProductTelemetrySettings } from "@polaris/protocol";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import type { HostConnection, HostStatus } from "../../runtime/hostConnection.ts";
import { devTelemetry, useDevTelemetry } from "./dev.ts";
import type { HostTelemetry, SettingAccess } from "./model.ts";
import { readHostTelemetry, type SettingHost, settleSetting, writeEverywhere } from "./source.ts";

export interface TelemetryHost {
  readonly connection: HostConnection;
  readonly status: HostStatus;
}

/** Bumped after every write, so each reader on the phone reads the setting again. */
let revision = 0;

/** The choice made on this phone, for this app's life: a Host that reconnects is brought to it. */
let chosen: ProductTelemetrySettings | null = null;

const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

const changed = () => {
  revision += 1;

  for (const listener of listeners) listener();
};

/** The owner's own Hosts, connected now: a Teammate's shared Host doesn't carry this setting. */
const reachable = (hosts: ReadonlyArray<TelemetryHost>) =>
  hosts.filter((h) => h.connection.teammate === null && h.status.state === "connected");

const keyOf = (hosts: ReadonlyArray<TelemetryHost>) =>
  hosts.map((h) => `${h.connection.hostId}:${h.status.epoch}`).join(",");

const settingHosts = (hosts: ReadonlyArray<TelemetryHost>): ReadonlyArray<SettingHost> =>
  hosts.map(({ connection }) => ({ hostId: connection.hostId, run: connection.run }));

export interface TelemetrySetting {
  readonly access: SettingAccess;
  /** Writes `change(current)` to every connected Host; no-op until the setting is read. */
  readonly update: (
    change: (value: ProductTelemetrySettings) => ProductTelemetrySettings
  ) => Promise<void>;
}

export const useTelemetrySetting = (hosts: ReadonlyArray<TelemetryHost>): TelemetrySetting => {
  const dev = useDevTelemetry();
  const live = reachable(hosts);
  const key = keyOf(live);
  const seen = useSyncExternalStore(subscribe, () => revision);
  const [access, setAccess] = useState<SettingAccess>({ kind: "loading" });
  const read = useEffectEvent(() => settleSetting(settingHosts(live), chosen));

  useEffect(() => {
    let current = true;

    void read().then((next) => {
      if (current) setAccess(next);
    });

    return () => {
      current = false;
    };
  }, [key, seen]);

  const update: TelemetrySetting["update"] = async (change) => {
    if (access.kind !== "ready") return;
    const value = change(access.value);
    chosen = value;
    setAccess({ kind: "ready", value });
    await writeEverywhere(settingHosts(live), value);
    changed();
  };

  if (dev !== null) return { access: dev.access, update: devTelemetry.update };

  return { access, update };
};

export interface HostTelemetryRow {
  readonly hostId: string;
  readonly name: string;
  readonly telemetry: HostTelemetry;
}

/** Each Host's row, in the order given; offline and older Hosts say so without a call. */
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
  if (status.state !== "connected") return { kind: "offline" };

  if (!status.capabilities.includes(PRODUCT_TELEMETRY_CAPABILITY)) return { kind: "unsupported" };

  return answer ?? { kind: "loading" };
};
