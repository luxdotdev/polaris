/**
 * Fixture Product telemetry for screenshots, in a development build launched with
 * `-polarisDevTelemetry held|sent|mixed|queued|too-old|failed|no-host`: synthetic Hosts and a
 * setting kept in memory.
 */
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  type ProductTelemetrySettings,
  type TelemetryStatus,
  Timestamp,
} from "@polaris/protocol";
import { Schema } from "effect";
import { useSyncExternalStore } from "react";
import { Platform, Settings } from "react-native";
import { afterWrite, applyAction, type HostConsent, type TelemetryAction } from "./actions.ts";
import type { HostTelemetry, SettingAccess } from "./model.ts";

const DevTelemetry = Schema.Literals([
  "held",
  "sent",
  "mixed",
  "queued",
  "too-old",
  "failed",
  "no-host",
]);

type DevTelemetry = typeof DevTelemetry.Type;

const LAUNCHED: DevTelemetry | null = (() => {
  if (!__DEV__ || Platform.OS !== "ios") return null;
  const value: unknown = Settings.get("polarisDevTelemetry");

  return Schema.is(DevTelemetry)(value) ? value : null;
})();

const hour = Timestamp.make("2026-12-09T14:00:00.000Z");

const status = (fields: Partial<TelemetryStatus>): HostTelemetry => ({
  kind: "status",
  status: {
    state: "sending",
    reason: null,
    tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
    lockedOff: false,
    lastReportHour: hour,
    queuedReports: 0,
    ...fields,
  },
});

const hostsFor = (held: boolean) => [
  {
    hostId: "studio",
    name: "studio",
    telemetry: held ? status({ state: "held", reason: "notice-pending" }) : status({}),
  },
  {
    hostId: "build-vm",
    name: "build-vm",
    telemetry: held
      ? status({ state: "held", reason: "notice-pending" })
      : status({ lastReportHour: Timestamp.make("2026-12-09T13:00:00.000Z") }),
  },
  {
    hostId: "pi-4",
    name: "pi-4",
    telemetry: status({ state: "off", reason: "do-not-track", lockedOff: true }),
  },
  { hostId: "old-laptop", name: "old-laptop", telemetry: { kind: "unsupported" } as const },
];

interface DevState {
  readonly access: SettingAccess;
  readonly hosts: ReadonlyArray<{
    readonly hostId: string;
    readonly name: string;
    readonly telemetry: HostTelemetry;
  }>;
}

const consentOf = (hostId: string, setting: ProductTelemetrySettings): HostConsent => ({
  hostId,
  setting,
  tiers: {
    usageMetrics: setting.usageMetrics,
    crashReports: setting.crashReports,
    cpuProfiles: setting.cpuProfiles,
  },
});

const settingFor = (mode: DevTelemetry): ProductTelemetrySettings =>
  mode === "held"
    ? DEFAULT_PRODUCT_TELEMETRY_SETTINGS
    : { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, noticeDismissedAt: hour };

const readyFor = (mode: DevTelemetry): SettingAccess => {
  const setting = settingFor(mode);
  const vm = consentOf("build-vm", setting);
  // A non-explicit Nightly Host sends CPU profiles by its Channel's default.
  const nightly = { ...vm, tiers: { ...vm.tiers, cpuProfiles: true } };

  return { kind: "ready", hosts: [consentOf("studio", setting), mode === "mixed" ? nightly : vm] };
};

const initial = (mode: DevTelemetry): DevState => {
  const hosts = hostsFor(mode === "held");

  if (mode === "too-old" || mode === "failed" || mode === "no-host")
    return { access: { kind: mode }, hosts: mode === "no-host" ? [] : hosts };

  return { access: readyFor(mode), hosts };
};

let state: DevState | null = LAUNCHED === null ? null : initial(LAUNCHED);

const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

export const devTelemetry = {
  act: async (action: TelemetryAction) => {
    if (state === null || state.access.kind !== "ready") return;

    const hosts = state.access.hosts.map((host) => {
      const next = applyAction(host, action);

      return next === null ? host : afterWrite(host, next);
    });

    const held = hosts.some((host) => host.setting.noticeDismissedAt === null);
    state = { access: { kind: "ready", hosts }, hosts: hostsFor(held) };

    for (const listener of listeners) listener();
  },
};

/** The fixture, or null in a release build or a normal launch. */
export const useDevTelemetry = (): DevState | null => useSyncExternalStore(subscribe, () => state);

/** A synthetic report body in the schema's shape, for the Last report sheet. */
export const devLastReport = () => ({
  kind: "report" as const,
  hour,
  sentAt: LAUNCHED === "queued" ? null : hour,
  report: {
    installationId: "(shown on your computer)",
    hour,
    version: "0.15.0",
    channel: "stable",
    os: "macos",
    arch: "arm64",
    performanceClass: "high",
    views: { orchestrate: 41, review: 9 },
    turns: [{ harness: "claude-code", model: "claude-opus-5-5", count: 12, outputTokens: 48210 }],
    memoryMb: { p50: 612, p95: 840 },
  },
});
