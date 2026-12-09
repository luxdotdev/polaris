/**
 * The Product telemetry setting and each Host's status as React state. The setting is read through
 * the first connected Host that relays it; a write anywhere re-reads it everywhere on the phone.
 */
import { PRODUCT_TELEMETRY_CAPABILITY, type ProductTelemetrySettings } from "@polaris/protocol";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import type { HostConnection, HostStatus } from "../../runtime/hostConnection.ts";
import { devTelemetry, useDevTelemetry } from "./dev.ts";
import type { HostTelemetry, SettingAccess } from "./model.ts";
import { readHostTelemetry, readSetting, writeSetting } from "./source.ts";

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

/** The owner's own Hosts, connected now: a Teammate's shared Host doesn't carry this setting. */
const reachable = (hosts: ReadonlyArray<TelemetryHost>) =>
  hosts.filter((h) => h.connection.teammate === null && h.status.state === "connected");

const keyOf = (hosts: ReadonlyArray<TelemetryHost>) =>
  hosts.map((h) => `${h.connection.hostId}:${h.status.epoch}`).join(",");

const firstReadable = async (hosts: ReadonlyArray<TelemetryHost>): Promise<SettingAccess> => {
  for (const host of hosts) {
    try {
      const value = await host.connection.run((client) => readSetting(client));

      return { kind: "ready", value, hostId: host.connection.hostId };
    } catch {
      // This Host has no Desktop App to relay to; the next one may.
    }
  }

  return { kind: "unavailable" };
};

export interface TelemetrySetting {
  readonly access: SettingAccess;
  /** Writes `change(current)` through the Host it was read from; no-op until it is ready. */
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
  const read = useEffectEvent(() => firstReadable(live));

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
    const host = live.find((h) => h.connection.hostId === access.hostId);

    if (host === undefined) return;
    const value = change(access.value);
    setAccess({ ...access, value });
    await host.connection.run((client) => writeSetting(client, value)).catch(() => undefined);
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
