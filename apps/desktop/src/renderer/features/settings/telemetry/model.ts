/**
 * Settings → Product telemetry (ENG-1384, ADR 0142): the consent changes the page and the
 * transcript notice make, and what each Host's answers read as on the page.
 */
import type {
  ProductTelemetrySettings,
  TelemetryInstallationIdEntry,
  TelemetryOffReason,
  TelemetryTiers,
} from "@polaris/protocol";
import { channelDefaults, type TelemetryChannel } from "@polaris/telemetry";
import type {
  TelemetryLastReportView,
  TelemetryStatusView,
} from "../../../../shared/telemetryContract.ts";

export type TelemetryTier = keyof TelemetryTiers;

/** Shown in the transcript until dismissed, turned off, or the Settings page is opened. */
export const noticeShown = (settings: ProductTelemetrySettings): boolean =>
  settings.noticeDismissedAt === null;

/** Dismiss, or opening the page: reports may go from now on. Kept as it was once released. */
export const releaseHold = (
  settings: ProductTelemetrySettings,
  now: string
): ProductTelemetrySettings =>
  settings.noticeDismissedAt === null ? { ...settings, noticeDismissedAt: now } : settings;

/** The notice's Turn off: every tier off, by choice, and the notice gone. */
export const turnOff = (
  settings: ProductTelemetrySettings,
  now: string
): ProductTelemetrySettings =>
  releaseHold(
    { ...settings, usageMetrics: false, crashReports: false, cpuProfiles: false, explicit: true },
    now
  );

/** The tiers as they apply: the user's choices once made, else the channel's defaults. */
export const effectiveTiers = (
  settings: ProductTelemetrySettings,
  channel: TelemetryChannel
): TelemetryTiers =>
  settings.explicit
    ? {
        usageMetrics: settings.usageMetrics,
        crashReports: settings.crashReports,
        cpuProfiles: settings.cpuProfiles,
      }
    : channelDefaults(channel);

export const tiersAside = (settings: ProductTelemetrySettings, channel: TelemetryChannel) =>
  settings.explicit ? "Your choices" : `${channel === "nightly" ? "Nightly" : "Stable"} defaults`;

/** What the page knows of one Host's Product telemetry. */
export type HostTelemetry =
  | { readonly kind: "loading" }
  | { readonly kind: "offline" }
  | { readonly kind: "reconnecting" }
  | { readonly kind: "needs-attention" }
  | { readonly kind: "older-daemon" }
  | { readonly kind: "failed"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly status: TelemetryStatusView;
      readonly lastReport: TelemetryLastReportView | null;
      /** Null where this Client can't read them: they are Desktop App only (ENG-1705). */
      readonly ids: ReadonlyArray<TelemetryInstallationIdEntry> | null;
    };

export interface TelemetryHost {
  readonly key: string;
  readonly name: string;
  readonly colour: string;
  readonly telemetry: HostTelemetry;
  /** This Desktop App's own row rather than a Host's ("This Mac · app"). */
  readonly app?: boolean;
}

const ENVIRONMENT: Partial<Record<TelemetryOffReason, string>> = {
  "do-not-track": "DO_NOT_TRACK",
  "env-disabled": "POLARIS_TELEMETRY=0",
  ci: "CI",
  "development-build": "a development build",
};

const REASON: Record<TelemetryOffReason, string> = {
  "do-not-track": "DO_NOT_TRACK is set there",
  "env-disabled": "POLARIS_TELEMETRY=0 is set there",
  ci: "it runs in CI",
  "development-build": "it runs a development build",
  "user-disabled": "you turned it off",
  "notice-pending": "it waits for the notice to be dismissed",
};

/** The node's mono reason when the environment, not the user, turned a Host off. */
const SHORT_REASON: Partial<Record<TelemetryOffReason, string>> = {
  "do-not-track": "DO_NOT_TRACK",
  "env-disabled": "POLARIS_TELEMETRY=0",
  ci: "CI",
  "development-build": "DEV BUILD",
};

/** The environment that forces a Host off, or null when the user's setting decides. */
export const environmentOff = (status: TelemetryStatusView): string | null =>
  status.lockedOff && status.reason !== null ? (ENVIRONMENT[status.reason] ?? null) : null;

export type NodeTone = "sending" | "quiet" | "off";

export interface HostNode {
  readonly key: string;
  readonly name: string;
  readonly colour: string;
  /** The mono fact: the last report's hour, OFF, HELD, OFFLINE… */
  readonly fact: string;
  readonly tone: NodeTone;
}

const APP = " · app";

/** "This Mac · app" for this app's own row, else the Host's name. */
export const displayName = (host: TelemetryHost) => (host.app ? `${host.name}${APP}` : host.name);

const node = (host: TelemetryHost, fact: string, tone: NodeTone): HostNode => ({
  key: host.key,
  name: displayName(host),
  colour: host.colour,
  fact,
  tone,
});

const readyNode = (
  host: TelemetryHost,
  status: TelemetryStatusView,
  hour: (iso: string) => string
): HostNode => {
  if (status.state === "off") {
    const why = status.reason === null ? undefined : SHORT_REASON[status.reason];

    return node(host, why === undefined ? "OFF" : `OFF · ${why}`, "off");
  }

  if (status.state === "held") return node(host, "HELD", "quiet");

  return node(
    host,
    status.lastReportHour === null ? "NO REPORT" : hour(status.lastReportHour),
    "sending"
  );
};

export const hostNode = (host: TelemetryHost, hour: (iso: string) => string): HostNode => {
  const t = host.telemetry;

  switch (t.kind) {
    case "loading":
      return node(host, "…", "quiet");
    case "offline":
      return node(host, "OFFLINE", "off");
    case "reconnecting":
      return node(host, "RECONNECTING", "quiet");
    case "needs-attention":
      return node(host, "NEEDS ATTENTION", "off");
    case "older-daemon":
      return node(host, "UPDATE", "off");
    case "failed":
      return node(host, "ERROR", "off");
    case "ready":
      return readyNode(host, t.status, hour);
  }
};

const statusOf = (host: TelemetryHost) =>
  host.telemetry.kind === "ready" ? host.telemetry.status : null;

const sendingStatuses = (hosts: ReadonlyArray<TelemetryHost>) =>
  hosts.flatMap((h) => {
    const status = statusOf(h);

    return status?.state === "sending" ? [status] : [];
  });

/** The output rails as the Hosts report them, not as the switches ask. */
export const reportedRails = (hosts: ReadonlyArray<TelemetryHost>) => {
  const sending = sendingStatuses(hosts);

  return {
    reports: sending.some((s) => s.tiers.usageMetrics || s.tiers.crashReports),
    profiles: sending.some((s) => s.tiers.cpuProfiles),
  };
};

/** The card's aside: how many send, how many are still being asked, and the newest report. */
export const whereAside = (hosts: ReadonlyArray<TelemetryHost>, hour: (iso: string) => string) => {
  const sending = sendingStatuses(hosts);
  const hours = sending.flatMap((s) => (s.lastReportHour === null ? [] : [s.lastReportHour]));
  const newest = hours.toSorted().at(-1);
  const checking = hosts.filter((h) => h.telemetry.kind === "loading").length;
  const count = `Sending from ${sending.length} of ${hosts.length}`;
  const counted = checking === 0 ? count : `${count} · checking ${checking}`;

  return newest === undefined ? counted : `${counted} · last report ${hour(newest)}`;
};

const offLine = (host: TelemetryHost): string | null => {
  const status = statusOf(host);

  if (status === null || status.state !== "off" || status.reason === null) return null;

  return `${displayName(host)} sends nothing: ${REASON[status.reason]}.`;
};

const problemLine = (host: TelemetryHost): string | null => {
  const t = host.telemetry;
  const name = displayName(host);

  switch (t.kind) {
    case "failed":
      return `Couldn’t read ${name}: ${t.message}`;
    case "older-daemon":
      return `${name} needs a newer Daemon to report telemetry.`;
    case "offline":
      return `${name} is offline, so its status is unknown here.`;
    case "reconnecting":
      return `${name} is reconnecting; its status shows once it’s back.`;
    case "needs-attention":
      return `${name} needs attention before it can connect; its status shows once it does.`;
    default:
      return null;
  }
};

const heldLine = (host: TelemetryHost): string | null =>
  statusOf(host)?.state === "held"
    ? `${displayName(host)} holds its reports until you dismiss the notice.`
    : null;

const noReportLine = (host: TelemetryHost): string | null => {
  const status = statusOf(host);

  return status?.state === "sending" && status.lastReportHour === null
    ? `${displayName(host)} hasn’t sent a report yet; the first goes at the end of the hour.`
    : null;
};

const TIER_NAMES: Record<TelemetryTier, string> = {
  usageMetrics: "usage metrics",
  crashReports: "crash reports",
  cpuProfiles: "CPU profiles",
};

const TIER_ORDER: ReadonlyArray<TelemetryTier> = ["usageMetrics", "crashReports", "cpuProfiles"];

/** A Host whose own choice differs from this app's (a phone changed it while this was away). */
const differsLine =
  (wanted: TelemetryTiers) =>
  (host: TelemetryHost): string | null => {
    const status = statusOf(host);

    if (status === null || status.lockedOff) return null;

    if (TIER_ORDER.every((tier) => status.tiers[tier] === wanted[tier])) return null;
    const on = TIER_ORDER.flatMap((tier) => (status.tiers[tier] ? [TIER_NAMES[tier]] : []));

    return on.length === 0
      ? `${displayName(host)} has every kind turned off there.`
      : `${displayName(host)} sends ${on.join(" and ")} only, as set there.`;
  };

const checkingLine = (hosts: ReadonlyArray<TelemetryHost>): string | null => {
  const names = hosts.flatMap((h) => (h.telemetry.kind === "loading" ? [displayName(h)] : []));

  return names.length === 0 ? null : `Checking ${names.join(", ")}…`;
};

/** The footer: every Host that isn't sending as chosen, by the most important kind of reason. */
export const whereStatus = (
  hosts: ReadonlyArray<TelemetryHost>,
  wanted: TelemetryTiers
): string => {
  if (hosts.every((h) => h.app === true))
    return "No hosts yet. Each host you add sends its own reports.";

  const offOrUnknown = (host: TelemetryHost) => offLine(host) ?? problemLine(host);

  for (const line of [offOrUnknown, differsLine(wanted), heldLine, noReportLine]) {
    const found = hosts.flatMap((h) => line(h) ?? []);

    if (found.length > 0) return found.join(" ");
  }

  return checkingLine(hosts) ?? "Every host sends once an hour while Polaris runs.";
};

export interface LastReportPick {
  readonly host: TelemetryHost;
  readonly report: TelemetryLastReportView;
}

/** The newest report any Host produced, sent or still queued. */
export const latestReport = (hosts: ReadonlyArray<TelemetryHost>): LastReportPick | null =>
  hosts
    .flatMap((host) =>
      host.telemetry.kind === "ready" && host.telemetry.lastReport !== null
        ? [{ host, report: host.telemetry.lastReport }]
        : []
    )
    .toSorted((a, b) => a.report.hour.localeCompare(b.report.hour))
    .at(-1) ?? null;

/** What the Last report card shows: a report, or why there is none to show. */
export type LastReportView =
  | ({ readonly kind: "report" } & LastReportPick)
  /** Hosts whose last report couldn't be read here: they may have sent one. */
  | { readonly kind: "unavailable"; readonly names: ReadonlyArray<string> }
  | { readonly kind: "checking" }
  | { readonly kind: "none" };

/** A row whose last report is unknown: not read, and not still being read. */
const unreadable = (host: TelemetryHost) =>
  host.telemetry.kind !== "ready" && host.telemetry.kind !== "loading";

export const lastReportView = (hosts: ReadonlyArray<TelemetryHost>): LastReportView => {
  const picked = latestReport(hosts);

  if (picked !== null) return { kind: "report", ...picked };
  const names = hosts.flatMap((h) => (unreadable(h) ? [displayName(h)] : []));

  if (names.length > 0) return { kind: "unavailable", names };

  return hosts.some((h) => h.telemetry.kind === "loading")
    ? { kind: "checking" }
    : { kind: "none" };
};

/** `7c1e…a40b`: enough to tell IDs apart and to see that a reset changed them. */
export const shortId = (id: string) => `${id.slice(0, 4)}…${id.slice(-4)}`;

export interface IdRow {
  readonly key: string;
  readonly name: string;
  readonly colour: string;
  readonly fact: string;
  readonly offline: boolean;
}

const idRowsOf = (host: TelemetryHost): ReadonlyArray<IdRow> => {
  const base = {
    name: displayName(host),
    colour: host.colour,
    offline: false,
  };

  const t = host.telemetry;

  if (t.kind === "offline") return [{ ...base, key: host.key, fact: "", offline: true }];

  if (t.kind === "loading") return [{ ...base, key: host.key, fact: "…" }];

  if (t.kind === "reconnecting") return [{ ...base, key: host.key, fact: "Reconnecting" }];

  if (t.kind === "needs-attention") return [{ ...base, key: host.key, fact: "Needs attention" }];

  if (t.kind !== "ready") return [{ ...base, key: host.key, fact: "Unknown" }];

  const env = environmentOff(t.status);

  if (env !== null) return [{ ...base, key: host.key, fact: `Not sent · ${env}` }];

  if (t.ids === null) return [{ ...base, key: host.key, fact: "Desktop App only" }];

  if (t.ids.length === 0) return [{ ...base, key: host.key, fact: "None yet" }];

  return t.ids.map((entry) => ({
    ...base,
    key: `${host.key}:${entry.processKind}`,
    name: entry.processKind === "client" ? `${host.name}${APP}` : host.name,
    fact: shortId(entry.installationId),
  }));
};

export const idRows = (hosts: ReadonlyArray<TelemetryHost>): ReadonlyArray<IdRow> =>
  hosts.flatMap(idRowsOf);

/** The Hosts whose IDs a reset would replace: those whose IDs read and aren't off by environment. */
export const resettable = (hosts: ReadonlyArray<TelemetryHost>): ReadonlyArray<TelemetryHost> =>
  hosts.filter(
    (h) =>
      h.telemetry.kind === "ready" &&
      h.telemetry.ids !== null &&
      environmentOff(h.telemetry.status) === null
  );
