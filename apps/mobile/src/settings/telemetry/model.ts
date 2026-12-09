/**
 * Product telemetry (DESIGN.md § Product telemetry, T1 and T2; ADR 0142) as data: the copy, the
 * tier switches, each Host's status line and what each choice writes to the Client Setting.
 */
import type {
  ProductTelemetrySettings,
  TelemetryLastReport,
  TelemetryOffReason,
  TelemetryStatus,
  TelemetryTiers,
} from "@polaris/protocol";
import { Match } from "effect";

export const TELEMETRY_TITLE = "Product telemetry";

export const TELEMETRY_SUBTITLE =
  "Anonymous counts and timings sent to the Polaris team each hour. Never your code, prompts or names.";

/** T2: the notice above the composer, word for word. */
export const NOTICE_COPY = {
  title: "Help make Polaris better with anonymous usage metrics",
  caption:
    "Counts and timings each hour, never your code or prompts. Nothing is sent until you dismiss this.",
  whatsSent: "What's sent",
  turnOff: "Turn off",
  dismiss: "Dismiss",
} as const;

export type Tier = keyof TelemetryTiers;

export const TIERS: ReadonlyArray<{
  readonly tier: Tier;
  readonly title: string;
  readonly caption: string;
}> = [
  {
    tier: "usageMetrics",
    title: "Usage metrics",
    caption:
      "Which views and models you use, how fast turns stream, how much memory Polaris takes.",
  },
  {
    tier: "crashReports",
    title: "Crash reports",
    caption: "Where Polaris's own code failed, with paths and messages removed.",
  },
  {
    tier: "cpuProfiles",
    title: "CPU profiles",
    caption:
      "At most one a day, when Polaris runs slower than its budget. Off on Stable, on for Nightly.",
  },
];

export const TIERS_FOOTER =
  "Applies to every host you connect. DO_NOT_TRACK or POLARIS_TELEMETRY=0 on a host turns all three off there.";

export const NEVER_SENT: ReadonlyArray<string> = [
  "Prompts, replies and tool output",
  "Code, diffs and file contents",
  "File paths and URLs",
  "Repo, branch, workspace and host names",
  "Error messages (only the kind of error)",
  "Your account, email or IP address",
];

/** Where the setting can be changed from the phone (see `source.ts`). */
export type SettingAccess =
  | { readonly kind: "loading" }
  /** No connected Host holds the setting yet (none connected, or each Daemon predates it). */
  | { readonly kind: "unavailable" }
  | { readonly kind: "ready"; readonly value: ProductTelemetrySettings };

export const SETTING_UNAVAILABLE = "Change these once a host with a newer Polaris is connected.";

/** Settings' row line: which tiers are on, for every Host. */
export const settingLine = (access: SettingAccess): string => {
  if (access.kind === "loading") return "Checking…";

  if (access.kind === "unavailable") return "No host to set it on";
  const on = TIERS.flatMap(({ tier, title }) => (access.value[tier] ? [title] : []));

  if (on.length === 0) return "Off";

  return [on[0], ...on.slice(1).map((title) => title.toLowerCase())].join(", ");
};

/** A switch flipped: the choice is explicit from now on and sticks across Channels (ADR 0142). */
export const withTier = (
  value: ProductTelemetrySettings,
  tier: Tier,
  on: boolean
): ProductTelemetrySettings => ({ ...value, [tier]: on, explicit: true });

/**
 * A Host's value with `chosen`'s tiers applied only where they turn one off: a stale choice from
 * this phone never re-enables a tier the user has since turned off elsewhere (ADR 0142).
 */
export const withoutMore = (
  held: ProductTelemetrySettings,
  chosen: ProductTelemetrySettings
): ProductTelemetrySettings => ({
  usageMetrics: held.usageMetrics && chosen.usageMetrics,
  crashReports: held.crashReports && chosen.crashReports,
  cpuProfiles: held.cpuProfiles && chosen.cpuProfiles,
  explicit: held.explicit || chosen.explicit,
  noticeDismissedAt: held.noticeDismissedAt,
});

/** The notice's Turn off: every tier off, explicit, and the notice gone. */
export const turnedOff = (
  value: ProductTelemetrySettings,
  now: string
): ProductTelemetrySettings => ({
  ...value,
  usageMetrics: false,
  crashReports: false,
  cpuProfiles: false,
  explicit: true,
  noticeDismissedAt: value.noticeDismissedAt ?? now,
});

/** Dismissing the notice, or opening this page, releases the held Reports. */
export const dismissed = (
  value: ProductTelemetrySettings,
  now: string
): ProductTelemetrySettings =>
  value.noticeDismissedAt === null ? { ...value, noticeDismissedAt: now } : value;

const anyTier = (value: TelemetryTiers) =>
  value.usageMetrics || value.crashReports || value.cpuProfiles;

/** The notice shows only while Reports are held for it and something would be sent. */
export const noticeShows = (access: SettingAccess): boolean =>
  access.kind === "ready" && access.value.noticeDismissedAt === null && anyTier(access.value);

/** One Host's row on the page. */
export type HostTelemetry =
  | { readonly kind: "loading" }
  | { readonly kind: "offline" }
  /** Its Daemon predates Product telemetry, or doesn't implement it yet. */
  | { readonly kind: "unsupported" }
  /** It answered with something else: a dropped link, a storage error. */
  | { readonly kind: "failed" }
  | { readonly kind: "status"; readonly status: TelemetryStatus };

const reasonLine = (reason: TelemetryOffReason): string =>
  Match.value(reason).pipe(
    Match.when("do-not-track", () => "Off · DO_NOT_TRACK is set there"),
    Match.when("env-disabled", () => "Off · POLARIS_TELEMETRY=0 is set there"),
    Match.when("ci", () => "Off · running in CI"),
    Match.when("development-build", () => "Off · development build"),
    Match.when("user-disabled", () => "Off"),
    Match.when("notice-pending", () => "Held until you dismiss the notice"),
    Match.exhaustive
  );

/** "14:00" in the phone's time zone, as the Desktop App's diagram labels a report hour. */
export const reportHour = (iso: string, timeZone?: string): string => {
  const options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hour12: false };

  if (timeZone !== undefined) options.timeZone = timeZone;

  return new Date(iso).toLocaleTimeString("en-GB", options);
};

const sendingLine = (status: TelemetryStatus, timeZone?: string): string => {
  const queued = status.queuedReports > 0 ? ` · ${status.queuedReports} queued` : "";

  if (status.lastReportHour === null) return `Sending · no report yet${queued}`;

  return `Sending · last report ${reportHour(status.lastReportHour, timeZone)}${queued}`;
};

/** A Host's line: what it sends, or why it sends nothing. */
export const hostLine = (host: HostTelemetry, timeZone?: string): string =>
  Match.value(host).pipe(
    Match.discriminatorsExhaustive("kind")({
      loading: () => "Checking…",
      offline: () => "Offline",
      unsupported: () => "Needs a newer Polaris on this host",
      failed: () => "Couldn't read its status",
      status: ({ status }) => {
        if (status.state === "sending") return sendingLine(status, timeZone);

        if (status.reason !== null) return reasonLine(status.reason);

        return status.state === "held" ? "Held until you dismiss the notice" : "Off";
      },
    })
  );

/** An environment override wins over the switches on that Host; it is drawn dashed, as in T1. */
export const hostOverridden = (host: HostTelemetry): boolean =>
  host.kind === "status" && host.status.lockedOff;

/** The page header's right side, e.g. "Sending from 3 of 4". */
export const sendingSummary = (hosts: ReadonlyArray<HostTelemetry>): string | null => {
  const known = hosts.filter((host) => host.kind === "status");

  if (known.length === 0) return null;
  const sending = known.filter((host) => host.status.state === "sending").length;

  return `Sending from ${sending} of ${known.length}`;
};

export const LAST_REPORT_ELSEWHERE =
  "This host shows its last report only to Polaris on your computer.";

/** The last report's body, indented as T1's Last report card shows it. */
export const reportText = (report: TelemetryLastReport["report"]): string =>
  JSON.stringify(report, null, 2);
