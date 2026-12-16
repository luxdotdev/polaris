/**
 * Product telemetry (DESIGN.md § Product telemetry, T1 and T2; ADR 0142) as data: the copy, the
 * tier switches, each Host's status line and what each choice writes to the Client Setting.
 */
import type {
  TelemetryLastReport,
  TelemetryOffReason,
  TelemetryStatus,
  TelemetryTiers,
} from "@polaris/protocol";
import { Match } from "effect";
import { AWAY_WORD, type AwayState } from "../../home/model/away.ts";
import { type HostConsent, type Tier, tierState } from "./actions.ts";

const capitalise = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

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

/** Where the setting can be changed from the phone (see `consent.ts`). */
export type SettingAccess =
  | { readonly kind: "loading" }
  /** None of the owner's Hosts is connected. */
  | { readonly kind: "no-host" }
  /** Each connected Host's Daemon predates the setting. */
  | { readonly kind: "too-old" }
  /** No connected Host answered with its setting. */
  | { readonly kind: "failed" }
  | { readonly kind: "ready"; readonly hosts: ReadonlyArray<HostConsent> };

/** Why the switches can't be changed: each case its own words, never shown as Off. */
export const accessBlocked = (access: SettingAccess): string | null =>
  Match.value(access).pipe(
    Match.discriminatorsExhaustive("kind")({
      loading: () => null,
      ready: () => null,
      "no-host": () => "Connect one of your hosts to change these.",
      "too-old": () => "Your connected hosts need a newer Polaris to change these.",
      failed: () => "Couldn't read these from your hosts.",
    })
  );

/** Settings' row line: which tiers are on, for every Host. */
export const settingLine = (access: SettingAccess): string =>
  Match.value(access).pipe(
    Match.discriminatorsExhaustive("kind")({
      loading: () => "Checking…",
      "no-host": () => "No host connected",
      "too-old": () => "Needs a newer Polaris",
      failed: () => "Couldn't read it",
      ready: ({ hosts }) => {
        const states = TIERS.map(({ tier, title }) => ({ title, state: tierState(hosts, tier) }));

        if (states.some(({ state }) => state === "mixed")) return "Differs by host";
        const on = states.flatMap(({ title, state }) => (state === "on" ? [title] : []));

        if (on.length === 0) return "Off";

        return [on[0], ...on.slice(1).map((title) => title.toLowerCase())].join(", ");
      },
    })
  );

const anyTier = (value: TelemetryTiers) =>
  value.usageMetrics || value.crashReports || value.cpuProfiles;

/** The notice shows while `hostId` holds Reports for it and would send something. */
export const noticeShows = (access: SettingAccess, hostId: string): boolean => {
  if (access.kind !== "ready") return false;
  const host = access.hosts.find((h) => h.hostId === hostId);

  return host !== undefined && host.setting.noticeDismissedAt === null && anyTier(host.tiers);
};

/** The Hosts holding Reports that this open page hasn't released yet, a Host that joined later too. */
export const toRelease = (
  access: SettingAccess,
  released: ReadonlySet<string>
): ReadonlyArray<string> =>
  access.kind === "ready"
    ? access.hosts.flatMap((h) =>
        h.setting.noticeDismissedAt === null && !released.has(h.hostId) ? [h.hostId] : []
      )
    : [];

/** An open page's release: true when `access` holds a Host it hasn't released, which it now has. */
export const pageRelease = () => {
  const released = new Set<string>();

  return (access: SettingAccess): boolean => {
    const hosts = toRelease(access, released);

    for (const hostId of hosts) released.add(hostId);

    return hosts.length > 0;
  };
};

/** Under the switches once the writes end, when a choice didn't reach every Host. */
export const SAVE_FAILED =
  "Couldn't save that on all your hosts. The switches show what they have now.";

export const EVERY_METRIC = {
  label: "Every metric",
  url: "https://polaris.lux.dev/docs/product-telemetry#every-metric",
} as const;

/** One Host's row on the page. */
export type HostTelemetry =
  | { readonly kind: "loading" }
  /** Not Connected: its real Connection State, never "offline" for a Host that's reconnecting. */
  | { readonly kind: "away"; readonly state: AwayState }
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
      away: ({ state }) => capitalise(AWAY_WORD[state]),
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

/** The line under a report: queued, or a preview of what was sent; nothing for any other state. */
export const reportNote = (sentAt: string | null): string =>
  sentAt === null
    ? "Queued on this host, not sent yet"
    : "A preview of what left this host, with its installation ID hidden";

/** The last report's body, indented as T1's Last report card shows it. */
export const reportText = (report: TelemetryLastReport["report"]): string =>
  JSON.stringify(report, null, 2);
