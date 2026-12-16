import { createHash } from "node:crypto";
import {
  formatCrashSignature,
  type CrashSignature,
  type LinearIssueIdentifier,
} from "@polaris/feedback";
import type { CrashFrame, TelemetryChannel } from "@polaris/telemetry";
import { signatureLine } from "../../_lib/linear/search";
import { compareVersions, parseVersion, type Version } from "../../../update/_lib/version";
import type { CrashBreakdown, DailyCrashSummary } from "./axiom";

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
  readonly isDuplicate: boolean;
  readonly comments: ReadonlyArray<{
    readonly id: string;
    readonly body: string;
    readonly createdAt: string;
  }>;
}

/** Linear priority scale: 1 Urgent, 2 High, 3 Medium, 4 Low. */
export type CrashPriority = 1 | 2 | 3 | 4;

/** Maps distinct affected Hosts on a UTC day to a Linear priority (1=Urgent .. 4=Low). */
export function priorityForHosts(affectedHosts: number): CrashPriority {
  if (affectedHosts >= 25) return 1;

  if (affectedHosts >= 5) return 2;

  if (affectedHosts >= 2) return 3;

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

const isDuplicateIssue = (issue: TrackedCrashIssue): boolean =>
  issue.isDuplicate || issue.state.name.toLowerCase() === "duplicate";

/** Picks the canonical non-duplicate ENG issue: oldest open, or most recently closed. */
export function selectCanonicalIssue(
  issues: ReadonlyArray<TrackedCrashIssue>
): TrackedCrashIssue | null {
  const candidates = issues.filter((issue) => !isDuplicateIssue(issue));

  if (candidates.length === 0) return null;

  const open = candidates.filter((issue) => !isClosedIssue(issue));

  if (open.length > 0) {
    return [...open].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0] ?? null;
  }

  const closedAt = (issue: TrackedCrashIssue) =>
    Date.parse(issue.completedAt ?? issue.canceledAt ?? issue.createdAt);

  return [...candidates].sort((a, b) => closedAt(b) - closedAt(a))[0] ?? null;
}

const DIAGNOSTICS_INTRO = "Anonymous Diagnostics crash counts (no Feedback attached).";

const S3_VERSION_LINE = /^- Versions:\s*(.+)$/gm;

const S2_CONTEXT_BLOCK = /```\n([^`]+)\n```\n\n\[Open Feedback in admin\]\(/;

const S2_APP_VERSION_LINE = /^appVersion:\s*(\S+)$/m;

const VERSION_TOKEN = /\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?/g;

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

function parseDescriptionVersions(description: string): ReadonlyArray<Version> {
  if (description.includes(DIAGNOSTICS_INTRO)) return parseS3Versions(description);

  // Only read the server-written context fence on Feedback issues, never untrusted Feedback prose.
  const context = S2_CONTEXT_BLOCK.exec(description)?.[1];
  const rawVersion = context ? S2_APP_VERSION_LINE.exec(context)?.[1] : undefined;
  const parsed = rawVersion ? parseVersion(rawVersion) : null;

  return parsed ? [parsed] : [];
}

/** Collects every valid Polaris version recorded in trusted issue metadata and daily crash comments. */
export function extractRecordedVersions(issue: TrackedCrashIssue): ReadonlyArray<Version> {
  const versions: Array<Version> = [];

  if (issue.description) versions.push(...parseDescriptionVersions(issue.description));

  for (const comment of issue.comments) {
    if (comment.body.startsWith("Daily crash counts · ")) {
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

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when `day`'s counts were already recorded on the issue description or a daily comment. */
export function hasDailyCount(issue: TrackedCrashIssue, day: string): boolean {
  if (
    issue.description &&
    issue.description.includes(DIAGNOSTICS_INTRO) &&
    new RegExp(`^- Day: ${escapeRegExp(day)}$`, "m").test(issue.description)
  ) {
    return true;
  }

  const heading = dailyHeading(day);

  return issue.comments.some((comment) => comment.body.startsWith(heading));
}

function uniqueSorted(values: ReadonlyArray<string>): ReadonlyArray<string> {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function formatVersionSummary(breakdowns: ReadonlyArray<CrashBreakdown>): string {
  const byVersion = new Map<string, Set<TelemetryChannel>>();

  for (const row of breakdowns) {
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

function formatSummaryBullets(
  day: string | null,
  summary: DailyCrashSummary
): ReadonlyArray<string> {
  const processes = uniqueSorted(summary.breakdowns.map((row) => row.processKind));
  const tags = uniqueSorted(summary.breakdowns.map((row) => row.tag));

  return [
    ...(day ? [`- Day: ${day}`] : []),
    `- Affected Hosts: ${summary.affectedHosts}`,
    `- Crashes: ${summary.crashes}`,
    `- Versions: ${formatVersionSummary(summary.breakdowns)}`,
    `- Processes: ${processes.join(", ")}`,
    `- Tags: ${tags.join(", ")}`,
  ];
}

function polarisFrames(
  frames: ReadonlyArray<typeof CrashFrame.Type>
): ReadonlyArray<typeof CrashFrame.Type> {
  return frames.filter((frame) => frame.package !== "external");
}

/** Formats the Linear issue title for a newly discovered Crash Signature. */
export function formatCrashTitle(
  summary: DailyCrashSummary,
  frames: ReadonlyArray<typeof CrashFrame.Type>
): string {
  const short = formatCrashSignature(summary.signature);
  const top = polarisFrames(frames)[0];

  if (top) return `Crash ${short}: ${top.package} ${top.file} (${top.fn})`;

  const primary = summary.breakdowns[0];

  return primary ? `Crash ${short} (${primary.processKind} · ${primary.tag})` : `Crash ${short}`;
}

/** Formats the description of a newly opened ENG Triage crash issue (line 1 matches S2 dedupe). */
export function formatNewIssueDescription(
  day: string,
  summary: DailyCrashSummary,
  frames: ReadonlyArray<typeof CrashFrame.Type>
): string {
  const sections = [
    signatureLine(summary.signature),
    DIAGNOSTICS_INTRO,
    formatSummaryBullets(day, summary).join("\n"),
    `### Breakdown\n\n${formatBreakdownTable(summary.breakdowns)}`,
  ];

  const own = polarisFrames(frames);

  if (own.length > 0) {
    const stack = own
      .slice(0, 16)
      .map((frame) => `${frame.package} ${frame.file}:${frame.line}:${frame.column} ${frame.fn}`)
      .join("\n");

    sections.push(`### Scrubbed stack (Polaris frames)\n\n\`\`\`\n${stack}\n\`\`\``);
  }

  return sections.join("\n\n");
}

/** Formats the daily count comment for an open Crash Signature issue. */
export function formatDailyComment(day: string, summary: DailyCrashSummary): string {
  return [
    dailyHeading(day),
    formatSummaryBullets(null, summary).join("\n"),
    formatBreakdownTable(summary.breakdowns),
  ].join("\n\n");
}

/** Formats the daily count comment added when a closed issue reopens as a Regression. */
export function formatRegressionComment(
  day: string,
  summary: DailyCrashSummary,
  newestVersion: string,
  previousVersion: string
): string {
  return [
    `${dailyHeading(day)} (reopened as Regression)`,
    `Reappeared in newer released version ${newestVersion} (previously seen through ${previousVersion}).`,
    formatSummaryBullets(null, summary).join("\n"),
    formatBreakdownTable(summary.breakdowns),
  ].join("\n\n");
}
