/**
 * Product telemetry consent across the owner's connected Hosts: reads each Host's setting, applies
 * a choice to each Host's latest value, and replays this phone's stored off choice (`intent.ts`).
 */
import type { ProductTelemetrySettings } from "@polaris/protocol";
import { Effect } from "effect";
import type { PreferenceStorage } from "../../push/preference.ts";
import {
  afterWrite,
  applyAction,
  effectiveTiers,
  type HostConsent,
  type TelemetryAction,
} from "./actions.ts";
import { createOffIntent } from "./intent.ts";
import type { HostTelemetry, SettingAccess } from "./model.ts";
import type { HostStatuses } from "./settingMachine.ts";
import {
  readHostTelemetry,
  readSettingOf,
  type SettingHost,
  type SettingReading,
  writeSetting,
} from "./source.ts";

type Reading = (
  | { readonly kind: "read"; readonly consent: HostConsent }
  | Exclude<SettingReading, { readonly kind: "read" }>
) & { readonly telemetry: HostTelemetry };

/** One Host's setting and the tiers it applies, and its status from the same read. */
const readConsent = (host: SettingHost): Promise<Reading> =>
  host
    .run((client) =>
      Effect.all([readSettingOf(client), readHostTelemetry(client)]).pipe(
        Effect.map(([reading, telemetry]): Reading => {
          if (reading.kind !== "read") return { ...reading, telemetry };
          const status = telemetry.kind === "status" ? telemetry.status : null;
          const tiers = effectiveTiers(reading.setting, status);

          return {
            kind: "read",
            consent: { hostId: host.hostId, setting: reading.setting, tiers },
            telemetry,
          };
        })
      )
    )
    .catch((): Reading => ({ kind: "failed", telemetry: { kind: "failed" } }));

const write = (host: SettingHost, value: ProductTelemetrySettings) =>
  host
    .run((client) => writeSetting(client, value))
    .then(
      (kept) => kept,
      () => null
    );

/** Applies `action` to one Host's latest value; the consent after it, or null if it failed. */
const applyTo = async (
  host: SettingHost,
  consent: HostConsent,
  action: TelemetryAction
): Promise<HostConsent | null> => {
  const next = applyAction(consent, action);

  if (next === null) return consent;
  const kept = await write(host, next);

  return kept === null ? null : afterWrite(consent, kept);
};

const accessOf = (readings: ReadonlyArray<Reading>): SettingAccess => {
  const hosts = readings.flatMap((r) => (r.kind === "read" ? [r.consent] : []));

  if (hosts.length > 0) return { kind: "ready", hosts };

  if (readings.length === 0) return { kind: "no-host" };

  return readings.every((r) => r.kind === "too-old") ? { kind: "too-old" } : { kind: "failed" };
};

const FAILED: HostTelemetry = { kind: "failed" };

export interface SettingRead {
  readonly access: SettingAccess;
  /** Each Host's status from the same read, so its row and the switches agree. */
  readonly statuses: HostStatuses;
}

export interface TelemetryConsent {
  /** Each Host's setting, after replaying this phone's off choice to any Host it hasn't reached. */
  readonly read: (hosts: ReadonlyArray<SettingHost>) => Promise<SettingRead>;
  /**
   * Applies `action` to each Host's latest value and remembers an off for Hosts it missed; false
   * when a Host that holds the setting didn't take it.
   */
  readonly act: (hosts: ReadonlyArray<SettingHost>, action: TelemetryAction) => Promise<boolean>;
}

export const createTelemetryConsent = (storage: PreferenceStorage): TelemetryConsent => {
  const intent = createOffIntent(storage);

  const replay = async (host: SettingHost, reading: Reading): Promise<Reading> => {
    if (reading.kind !== "read") return reading;
    const tiers = intent.pending(host.hostId);

    if (tiers.length === 0) return reading;
    const after = await applyTo(host, reading.consent, { kind: "off", tiers });

    if (after === null) return reading;
    intent.delivered(host.hostId, tiers);

    return { ...reading, consent: after };
  };

  return {
    read: async (hosts) => {
      await intent.loaded;

      const readings = await Promise.all(
        hosts.map(async (host) => replay(host, await readConsent(host)))
      );

      const statuses = Object.fromEntries(
        hosts.map((host, index) => [host.hostId, readings[index]?.telemetry ?? FAILED])
      );

      return { access: accessOf(readings), statuses };
    },
    act: async (hosts, action) => {
      await intent.loaded;

      const answers = await Promise.all(
        hosts.map(async (host) => {
          const reading = await readConsent(host);

          if (reading.kind !== "read") return { hostId: null, missed: reading.kind === "failed" };
          const after = await applyTo(host, reading.consent, action);

          return after === null
            ? { hostId: null, missed: true }
            : { hostId: host.hostId, missed: false };
        })
      );

      intent.record(
        action,
        answers.flatMap(({ hostId }) => (hostId === null ? [] : [hostId]))
      );

      return answers.every(({ missed }) => !missed);
    },
  };
};
