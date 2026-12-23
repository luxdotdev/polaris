import { createHash } from "node:crypto";
import {
  formatCrashSignature,
  type CrashSignature,
  type LinearIssueIdentifier,
} from "@polaris/feedback";
import type { TelemetryChannel } from "@polaris/telemetry";
import { signatureLine } from "../../_lib/linear/search";
import { compareVersions, parseVersion, type Version } from "../../../update/_lib/version";
import type {
  CrashBreakdown,
  DailyCrashBucket,
  RollingCrashSummary,
  VersionCrashCount,
} from "./axiom";

export type LinearWorkflowStateType =
  | "triage"
  | "backlog"
  | "unstarted"
  | "started"
  | "completed"
  | "canceled";

export interface TrackedCrashIssue {
  readonly id: string;
  readonly identifier: LinearIssueIdentifier;
  readonly description: string | null;
  readonly priority: number;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly canceledAt: string | null;
  readonly state: {
    readonly id: string;
    readonly name: string;
    readonly type: LinearWorkflowStateType;
  };
  readonly labels: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly comments: ReadonlyArray<{
    readonly id: string;
    readonly body: string;
    readonly createdAt: string;
  }>;
}

export interface DailyWatermark {
  readonly commentId: string | null;
  readonly crashes: number;
  readonly affectedHosts: number;
  readonly lastSeen: string | null;
  readonly versions: ReadonlySet<string>;
  readonly regressionBanner: string | null;
}

/** Linear priority scale: 1 Urgent, 2 High, 3 Medium, 4 Low. */
export type CrashPriority = 2 | 3 | 4;

/** Linear priority from established Hosts; never Urgent, which stays a human call (V-463). */
export function priorityForHosts(establishedHosts: number): CrashPriority {
  if (establishedHosts >= 5) return 2;

  if (establishedHosts >= 2) return 3;

  return 4;
}

/** True when `candidate` is more urgent than `current` (0 means unset in Linear). */
export function isHigherPriority(candidate: CrashPriority, current: number): boolean {
  return current <= 0 || candidate < current;
}

/** Checks that `(channel, appVersion)` matches Polaris's published release format. */
export function isReleaseVersion(channel: TelemetryChannel, appVersion: string): boolean {
  const parsed = parseVersion(appVersion);

  if (!parsed) return false;

  if (channel === "stable") return parsed.prerelease.length === 0;

  return /^\d+\.\d+\.\d+-nightly\.\d{8}$/.test(parsed.text);
}

/** Deterministic RFC 4122 v4-shaped UUID from a domain-separated SHA-256 digest. */
function deterministicUuid(domain: string, value: string): string {
  const bytes = createHash("sha256").update(`${domain}\0${value}`).digest().subarray(0, 16);

  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export const crashIssueUuid = (signature: CrashSignature): string =>
  deterministicUuid("polaris.feedback.crash-issue.v1", signature);

export const crashCommentUuid = (issueId: string, day: string): string =>
  deterministicUuid("polaris.feedback.crash-comment.v1", `${issueId}\0${day}`);

export const isClosedIssue = (issue: TrackedCrashIssue): boolean =>
  issue.state.type === "completed" || issue.state.type === "canceled";

const DIAGNOSTICS_INTRO = "Anonymous Diagnostics crash counts (no Feedback attached).";

const DAILY_HEADING_PATTERN =
  /^Daily crash counts · (\d{4}-\d{2}-\d{2})(?:\s+\(reopened as Regression\))?$/;

const S3_VERSION_LINE = /^- Versions:\s*(.+)$/gm;

const VERSION_TOKEN = /\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?/g;

const DAY_LINE = /^- Day:\s*(\d{4}-\d{2}-\d{2})$/m;

const HOSTS_LINE = /^- Affected Hosts:\s*(\d+)$/m;

const CRASHES_LINE = /^- Crashes:\s*(\d+)$/m;

const LAST_SEEN_LINE = /^- Last seen:\s*(\S+)$/m;

const REGRESSION_BANNER_LINE = /^(Reappeared in newer released version .+)$/m;

function parseS3Versions(text: string): ReadonlyArray<Version> {
  const found: Array<Version> = [];

  for (const match of text.matchAll(S3_VERSION_LINE)) {
    const rest = match[1] ?? "";

    for (const token of rest.matchAll(VERSION_TOKEN)) {
      const parsed = parseVersion(token[0]);

      if (parsed) found.push(parsed);
    }
  }

  return found;
}

function isDeterministicDiagnosticsIssue(
  signature: CrashSignature,
  issue: TrackedCrashIssue
): boolean {
  return (
    issue.id === crashIssueUuid(signature) &&
    Boolean(issue.description?.includes(DIAGNOSTICS_INTRO))
  );
}

/**
 * Collects trusted Polaris versions recorded on the issue.
 * Ignores Feedback descriptions and forwarded root descriptions; trusts only the deterministic
 * Diagnostics issue description and cron daily comments.
 */
export function extractRecordedVersions(
  signature: CrashSignature,
  issue: TrackedCrashIssue
): ReadonlyArray<Version> {
  const versions: Array<Version> = [];

  if (isDeterministicDiagnosticsIssue(signature, issue) && issue.description) {
    versions.push(...parseS3Versions(issue.description));
  }

  for (const comment of issue.comments) {
    const firstLine = comment.body.split(/\r?\n/, 1)[0] ?? "";

    if (DAILY_HEADING_PATTERN.test(firstLine)) {
      versions.push(...parseS3Versions(comment.body));
    }
  }

  return versions;
}

/** Returns the greatest semver in `versions`, or `null` when empty. */
export function highestVersion(versions: ReadonlyArray<Version>): Version | null {
  let best: Version | null = null;

  for (const version of versions) {
    if (best === null || compareVersions(version, best) > 0) best = version;
  }

  return best;
}

export const dailyHeading = (day: string): string => `Daily crash counts · ${day}`;

function parseWatermarkFields(body: string, commentId: string | null): DailyWatermark {
  const crashes = Number(CRASHES_LINE.exec(body)?.[1] ?? "0");
  const affectedHosts = Number(HOSTS_LINE.exec(body)?.[1] ?? "0");
  const lastSeen = LAST_SEEN_LINE.exec(body)?.[1] ?? null;
  const versions = new Set(parseS3Versions(body).map((version) => version.text));
  const regressionBanner = REGRESSION_BANNER_LINE.exec(body)?.[1] ?? null;

  return { commentId, crashes, affectedHosts, lastSeen, versions, regressionBanner };
}

/** Extracts per-day watermarks from cron daily comments (and legacy deterministic issue description). */
export function extractDailyWatermarks(
  signature: CrashSignature,
  issue: TrackedCrashIssue
): ReadonlyMap<string, DailyWatermark> {
  const watermarks = new Map<string, DailyWatermark>();

  if (isDeterministicDiagnosticsIssue(signature, issue) && issue.description) {
    const legacyDay = DAY_LINE.exec(issue.description)?.[1];

    if (legacyDay) {
      watermarks.set(legacyDay, parseWatermarkFields(issue.description, null));
    }
  }

  for (const comment of issue.comments) {
    const firstLine = comment.body.split(/\r?\n/, 1)[0] ?? "";
    const match = DAILY_HEADING_PATTERN.exec(firstLine);

    if (match?.[1]) {
      watermarks.set(match[1], parseWatermarkFields(comment.body, comment.id));
    }
  }

  return watermarks;
}

/** True when `bucket` contains newly arrived counts, timestamps or versions beyond `watermark`. */
export function needsDayReconciliation(
  bucket: DailyCrashBucket,
  watermark: DailyWatermark | undefined
): boolean {
  if (!watermark) return true;

  if (bucket.crashes > watermark.crashes || bucket.affectedHosts > watermark.affectedHosts) {
    return true;
  }

  if (watermark.lastSeen !== null && bucket.lastSeen > watermark.lastSeen) return true;

  return bucket.breakdowns.some((row) => !watermark.versions.has(row.appVersion));
}

function uniqueSorted(values: ReadonlyArray<string>): ReadonlyArray<string> {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function formatVersionSummary(
  entries: ReadonlyArray<Pick<VersionCrashCount, "appVersion" | "channel">>
): string {
  const byVersion = new Map<string, Set<TelemetryChannel>>();

  for (const row of entries) {
    const channels = byVersion.get(row.appVersion) ?? new Set<TelemetryChannel>();

    channels.add(row.channel);
    byVersion.set(row.appVersion, channels);
  }

  return [...byVersion.entries()]
    .sort(([a], [b]) => {
      const left = parseVersion(a);
      const right = parseVersion(b);

      if (left && right) return compareVersions(right, left);

      return a.localeCompare(b);
    })
    .map(([version, channels]) => `${version} (${uniqueSorted([...channels]).join("/")})`)
    .join(", ");
}

function formatVersionTable(versions: ReadonlyArray<VersionCrashCount>): string {
  const header = [
    "| Version | Channel | Affected Hosts | Crashes |",
    "| --- | --- | ---: | ---: |",
  ];

  const rows = versions.map(
    (row) => `| ${row.appVersion} | ${row.channel} | ${row.affectedHosts} | ${row.crashes} |`
  );

  return [...header, ...rows].join("\n");
}

function formatBreakdownTable(breakdowns: ReadonlyArray<CrashBreakdown>): string {
  const header = [
    "| Version | Channel | Process | Tag | Affected Hosts | Crashes |",
    "| --- | --- | --- | --- | ---: | ---: |",
  ];

  const rows = breakdowns.map(
    (row) =>
      `| ${row.appVersion} | ${row.channel} | ${row.processKind} | ${row.tag} | ${row.affectedHosts} | ${row.crashes} |`
  );

  return [...header, ...rows].join("\n");
}

function allBreakdowns(summary: RollingCrashSummary): ReadonlyArray<CrashBreakdown> {
  return summary.days.flatMap((bucket) => bucket.breakdowns);
}

/** Formats the Linear issue title for a newly discovered Crash Signature (no stack frames). */
export function formatCrashTitle(summary: RollingCrashSummary): string {
  const short = formatCrashSignature(summary.signature);
  const breakdowns = allBreakdowns(summary);
  const processes = uniqueSorted(breakdowns.map((row) => row.processKind));
  const tags = uniqueSorted(breakdowns.map((row) => row.tag));

  if (processes.length === 1 && tags.length === 1) {
    return `Crash ${short} (${processes[0]} · ${tags[0]})`;
  }

  if (processes.length === 1) return `Crash ${short} (${processes[0]})`;

  if (tags.length === 1) return `Crash ${short} (${tags[0]})`;

  return `Crash ${short}`;
}

/** Formats a newly opened ENG Triage crash issue (line 1 matches S2 dedupe; zero stack frames). */
export function formatNewIssueDescription(
  windowStartDay: string,
  windowEndDay: string,
  summary: RollingCrashSummary
): string {
  const breakdowns = allBreakdowns(summary);
  const processes = uniqueSorted(breakdowns.map((row) => row.processKind));
  const tags = uniqueSorted(breakdowns.map((row) => row.tag));

  const bullets = [
    `- Window: ${windowStartDay}..${windowEndDay}`,
    `- Affected Hosts: ${summary.affectedHosts}`,
    `- Established Hosts: ${summary.establishedHosts}`,
    `- Crashes: ${summary.crashes}`,
    `- First seen: ${summary.firstSeen}`,
    `- Last seen: ${summary.lastSeen}`,
    `- Versions: ${formatVersionSummary(summary.versions)}`,
    `- Processes: ${processes.join(", ")}`,
    `- Tags: ${tags.join(", ")}`,
  ];

  return [
    signatureLine(summary.signature),
    DIAGNOSTICS_INTRO,
    bullets.join("\n"),
    `### Versions\n\n${formatVersionTable(summary.versions)}`,
  ].join("\n\n");
}

const TRUNCATED_NOTE =
  "Too many combinations to list, so the table shows only those with the most Hosts.";

function formatDayBullets(bucket: DailyCrashBucket): string {
  const processes = uniqueSorted(bucket.breakdowns.map((row) => row.processKind));
  const tags = uniqueSorted(bucket.breakdowns.map((row) => row.tag));

  return [
    `- Affected Hosts: ${bucket.affectedHosts}`,
    `- Crashes: ${bucket.crashes}`,
    `- First seen: ${bucket.firstSeen}`,
    `- Last seen: ${bucket.lastSeen}`,
    `- Versions: ${formatVersionSummary(bucket.breakdowns)}`,
    `- Processes: ${processes.join(", ")}`,
    `- Tags: ${tags.join(", ")}`,
  ].join("\n");
}

/** Formats the daily count comment for an open Crash Signature issue (no stack frames). */
export function formatDailyComment(
  day: string,
  bucket: DailyCrashBucket,
  regressionBanner?: string | null
): string {
  const heading = regressionBanner
    ? `${dailyHeading(day)} (reopened as Regression)`
    : dailyHeading(day);

  const sections = [
    heading,
    ...(regressionBanner ? [regressionBanner] : []),
    formatDayBullets(bucket),
    formatBreakdownTable(bucket.breakdowns),
    ...(bucket.truncated ? [TRUNCATED_NOTE] : []),
  ];

  return sections.join("\n\n");
}

/** Formats the daily count comment added when a closed issue reopens as a Regression. */
export function formatRegressionComment(
  day: string,
  bucket: DailyCrashBucket,
  newestVersion: string,
  previousVersion: string
): string {
  return formatDailyComment(
    day,
    bucket,
    `Reappeared in newer released version ${newestVersion} (previously seen through ${previousVersion}).`
  );
}
