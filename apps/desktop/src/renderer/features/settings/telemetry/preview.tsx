/**
 * `#settings/telemetry…` fixtures (ENG-1384): fake Daemons answering the telemetry RPCs, one
 * scene per reachable state, and the notice in a transcript stand-in (Paper T2).
 */
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  PRODUCT_TELEMETRY_CAPABILITY,
  TelemetryInstallationId,
  type TelemetryStatus,
} from "@polaris/protocol";
import type { HostView } from "../../../../shared/api.ts";
import type { TelemetryLastReportView } from "../../../../shared/telemetryContract.ts";
import { settingsStore } from "../store.ts";
import { TelemetryNotice } from "./TelemetryNotice.tsx";

const COLOURS = ["#8FB0E8", "#C7A0E0", "#9FD0B4", "#E0B48F"] as const;

/** The scene's Hosts: the base fixture relabelled, with Product telemetry announced. */
export const telemetryHosts = (base: HostView, scene: string): ReadonlyArray<HostView> => {
  const make = (
    key: string,
    label: string,
    at: number,
    state: HostView["status"]["state"] = "connected"
  ): HostView => ({
    ...base,
    key,
    label,
    colour: COLOURS[at] ?? null,
    status: {
      ...base.status,
      state,
      capabilities: [...base.status.capabilities, PRODUCT_TELEMETRY_CAPABILITY],
    },
  });

  return scene === "telemetry"
    ? [
        make("studio", "Vega Studio", 0),
        make("vm", "Linux VM", 1),
        make("pi", "Raspberry Pi 4", 2),
        make("box", "Build box", 3, "reconnecting"),
        make("old", "Old Mac", 0, "needs-attention"),
      ]
    : [make("studio", "Vega Studio", 0), make("vm", "Linux VM", 1)];
};

const hour = (h: number) => `2026-12-09T${String(h).padStart(2, "0")}:00:00.000Z`;

const sending = (h: number): TelemetryStatus => ({
  state: "sending",
  reason: null,
  tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
  lockedOff: false,
  lastReportHour: hour(h),
  queuedReports: 0,
});

const DNT: TelemetryStatus = {
  ...sending(0),
  state: "off",
  reason: "do-not-track",
  lockedOff: true,
  tiers: { usageMetrics: false, crashReports: false, cpuProfiles: false },
  lastReportHour: null,
};

const STATUS = new Map<string, ReadonlyMap<string, TelemetryStatus>>([
  [
    "telemetry",
    new Map([
      ["studio", sending(14)],
      ["vm", sending(13)],
      ["pi", DNT],
    ]),
  ],
  [
    "telemetry-new",
    new Map<string, TelemetryStatus>([
      ["studio", { ...sending(0), state: "held", reason: "notice-pending", lastReportHour: null }],
      ["vm", { ...sending(0), lastReportHour: null }],
    ]),
  ],
]);

const REPORT: TelemetryLastReportView = {
  hour: hour(14),
  sentAt: "2026-12-09T15:00:04.000Z",
  report: {
    id: "7c1e…a40b",
    hour: hour(14),
    version: "0.15.0",
    channel: "stable",
    os: "macos",
    arch: "arm64",
    performanceClass: "high",
    views: { orchestrate: 41, review: 9 },
    turns: [{ harness: "claude-code", model: "claude-opus-5-5", count: 12, outputTokens: 48210 }],
    memoryMb: { p50: 612, p95: 840 },
  },
};

const IDS = new Map([
  ["studio", "7c1e"],
  ["vm", "3f9a"],
  ["pi", "b204"],
  ["box", "e5d0"],
]);

const NOT_IMPLEMENTED = {
  ok: false,
  error: { code: "TelemetryNotImplemented", message: "This Daemon doesn’t report telemetry yet." },
} as const;

/** This app's own row ("This Mac · app"): sending, with no report yet on a new install. */
const clientAnswer = (scene: string, method: string) => {
  const ok = <A,>(value: A) => ({ ok: true, value });

  switch (method) {
    case "telemetry.client.status":
      return ok(scene === "telemetry-new" ? { ...sending(0), lastReportHour: null } : sending(14));
    case "telemetry.client.installationIds":
    case "telemetry.client.resetInstallationIds":
      return ok({
        ids: [
          {
            processKind: "client",
            installationId: TelemetryInstallationId.make("c11e".repeat(8)),
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      });
    default:
      return ok(null);
  }
};

/** The fake Daemons' answer to a telemetry request, or null for any other method. */
export const telemetryAnswer = (scene: string, method: string, hostKey: string | null) => {
  if (method.startsWith("telemetry.client.")) return clientAnswer(scene, method);

  if (!method.startsWith("telemetry.") || hostKey === null) return null;

  if (scene === "telemetry-error") return NOT_IMPLEMENTED;
  const ok = <A,>(value: A) => ({ ok: true, value });

  switch (method) {
    case "telemetry.status":
      return ok(STATUS.get(scene)?.get(hostKey) ?? sending(14));
    case "telemetry.lastReport":
      return ok(scene === "telemetry" && hostKey === "studio" ? REPORT : null);
    case "telemetry.installationIds":
    case "telemetry.resetInstallationIds":
      return ok({
        ids: [
          {
            processKind: "daemon",
            installationId: TelemetryInstallationId.make((IDS.get(hostKey) ?? "0000").repeat(8)),
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      });
    default:
      return ok(null);
  }
};

/** The choice as main would load it: dismissed, so the page doesn't write on open. */
export const seedTelemetryChoice = (held: boolean) =>
  settingsStore.setState({
    version: "0.15.0",
    productTelemetry: {
      ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
      noticeDismissedAt: held ? null : "2026-12-09T10:00:00.000Z",
    },
  });

/** Paper T2: the last Turn, the notice, and a composer stand-in, in the conversation's column. */
export const NoticeScene = () => (
  <div className="bg-panel flex min-h-screen justify-center px-6 pt-10">
    <div className="flex w-[720px] max-w-full flex-col gap-4">
      <div className="bg-raised text-body text-text-default self-end rounded-[12px] px-3.5 py-2.5">
        Add retries to the webhook sender and cover the backoff in tests.
      </div>
      <p className="text-caption text-text-subtle">Read 4 files, edited 2 files, ran 3 commands</p>
      <p className="text-body text-text-default">
        Retries now back off at 1s, 4s and 16s, and give up after the third. The new tests in
        sender.test.ts cover each step and the give-up path; all 38 pass.
      </p>
      <TelemetryNotice />
      <div className="bg-raised flex flex-col gap-3 rounded-[16px] px-4 py-3.5 shadow-[inset_0_0_0_1px_var(--color-hairline)]">
        <span className="text-body text-text-faint">Ask Claude Code to do something next</span>
        <span className="text-caption text-text-subtle">Claude Code · Opus 5.5 · high</span>
      </div>
    </div>
  </div>
);
