/**
 * The setting machine run against the owner's Hosts (19-7): one copy for the phone, shared by the
 * Settings row, this page and each thread's notice, so they never disagree or write at once.
 */
import { PRODUCT_TELEMETRY_CAPABILITY } from "@polaris/protocol";
import { createMachineStore, type MachineStore } from "@polaris/view-state";
import type { HostConnection, HostStatus } from "../../runtime/hostConnection.ts";
import type { TelemetryAction } from "./actions.ts";
import type { TelemetryConsent } from "./consent.ts";
import type { HostTelemetry } from "./model.ts";
import {
  type HostStatuses,
  type SettingEffect,
  type SettingEvent,
  settingMachine,
  type SettingSnapshot,
} from "./settingMachine.ts";
import type { SettingHost } from "./source.ts";

const KEY = "setting";

export interface TelemetrySettingStore {
  readonly get: () => SettingSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** The connected Hosts now, and their key; a new key reads them. */
  readonly follow: (hosts: ReadonlyArray<SettingHost>, key: string) => void;
  readonly act: (action: TelemetryAction) => void;
  readonly retry: () => void;
  /** A test's teardown. */
  readonly clear: () => void;
}

export const createTelemetrySetting = (consent: TelemetryConsent): TelemetrySettingStore => {
  const store: MachineStore<SettingSnapshot, SettingEvent, SettingEffect> =
    createMachineStore(settingMachine);

  let hosts: ReadonlyArray<SettingHost> = [];

  const step = (event: SettingEvent) => {
    const { emitted, snapshot } = store.step(KEY, event);
    // An effect's payload is in the context it moved to: the read's ticket, the first queued choice.
    const { ticket, queue } = snapshot.context;

    for (const effect of emitted) {
      if (effect.type === "read")
        void consent.read(hosts).then(
          ({ access, statuses }) => step({ type: "readDone", ticket, access, statuses }),
          () => step({ type: "readDone", ticket, access: { kind: "failed" }, statuses: {} })
        );

      const [action] = queue;

      if (effect.type === "write" && action !== undefined)
        void consent.act(hosts, action).then(
          (ok) => step({ type: "written", ok }),
          () => step({ type: "written", ok: false })
        );
    }
  };

  return {
    get: () => store.get(KEY),
    subscribe: store.subscribe,
    follow: (next, key) => {
      hosts = next;
      step({ type: "follow", key });
    },
    act: (action) => step({ type: "act", action }),
    retry: () => step({ type: "retry" }),
    clear: () => {
      hosts = [];
      store.clear();
    },
  };
};

export interface TelemetryHost {
  readonly connection: HostConnection;
  readonly status: HostStatus;
}

export interface HostTelemetryRow {
  readonly hostId: string;
  readonly name: string;
  readonly telemetry: HostTelemetry;
}

const telemetryOf = (status: HostStatus, read: HostTelemetry | undefined): HostTelemetry => {
  if (status.state !== "connected") return { kind: "away", state: status.state };

  if (!status.capabilities.includes(PRODUCT_TELEMETRY_CAPABILITY)) return { kind: "unsupported" };

  return read ?? { kind: "loading" };
};

/** The owner's Hosts' rows; away and older Hosts say so, the rest as the setting's read found them. */
export const hostRowsOf = (
  hosts: ReadonlyArray<TelemetryHost>,
  statuses: HostStatuses
): ReadonlyArray<HostTelemetryRow> =>
  hosts.flatMap(({ connection, status }) =>
    connection.teammate === null
      ? [
          {
            hostId: connection.hostId,
            name: status.host?.hostname ?? connection.name,
            telemetry: telemetryOf(status, statuses[connection.hostId]),
          },
        ]
      : []
  );
