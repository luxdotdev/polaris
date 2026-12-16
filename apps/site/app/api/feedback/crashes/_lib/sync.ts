import type { ProcessKind, TelemetryChannel } from "@polaris/telemetry";
import { compareVersions, parseVersion, type Version } from "../../../update/_lib/version";
import type { CrashBreakdown, DailyCrashSource, DailyCrashSummary } from "./axiom";
import {
  crashCommentUuid,
  crashIssueUuid,
  extractRecordedVersions,
  formatCrashTitle,
  formatDailyComment,
  formatNewIssueDescription,
  formatRegressionComment,
  hasDailyCount,
  highestVersion,
  isClosedIssue,
  isHigherPriority,
  isReleaseVersion,
  priorityForHosts,
  selectCanonicalIssue,
  type TrackedCrashIssue,
} from "./format";
import type { CrashIssueTracker, EngMetadata, ReopenCrashIssueInput } from "./linear";

export type ReleaseCheck = (entry: {
  readonly channel: TelemetryChannel;
  readonly appVersion: string;
}) => Promise<boolean>;

export interface CrashSyncDeps {
  readonly day: string;
  readonly crashes: DailyCrashSource;
  readonly isReleased: ReleaseCheck;
  readonly tracker: CrashIssueTracker;
}

export interface CrashSyncResult {
  readonly day: string;
  readonly opened: number;
  readonly commented: number;
  readonly reopened: number;
  readonly skipped: number;
}

type Outcome = "opened" | "commented" | "reopened" | "skipped";

const PROCESS_LABELS: Readonly<Record<ProcessKind, string>> = {
  daemon: "Daemon",
  client: "Desktop",
};

function selectNewIssueLabels(
  meta: EngMetadata,
  breakdowns: ReadonlyArray<CrashBreakdown>
): ReadonlyArray<string> {
  const names = new Set<string>(["Crash"]);
  const processes = new Set(breakdowns.map((row) => row.processKind));

  if (processes.size === 1) {
    const [only] = processes;

    if (only) names.add(PROCESS_LABELS[only]);
  }

  const ids: Array<string> = [];

  for (const name of names) {
    const id = meta.labels.get(name);

    if (id) ids.push(id);
  }

  return ids;
}

function createReleaseFilter(isReleased: ReleaseCheck) {
  const cache = new Map<string, Promise<boolean>>();

  const check = (channel: TelemetryChannel, appVersion: string): Promise<boolean> => {
    if (!isReleaseVersion(channel, appVersion)) return Promise.resolve(false);
    const key = `${channel}:${appVersion}`;
    const existing = cache.get(key);

    if (existing) return existing;
    const pending = isReleased({ channel, appVersion });

    cache.set(key, pending);

    return pending;
  };

  return async (summary: DailyCrashSummary): Promise<DailyCrashSummary | null> => {
    const released: Array<CrashBreakdown> = [];

    for (const row of summary.breakdowns) {
      if (await check(row.channel, row.appVersion)) released.push(row);
    }

    if (released.length === 0) return null;

    if (released.length === summary.breakdowns.length) return summary;

    const crashes = released.reduce((sum, row) => sum + row.crashes, 0);
    const hostUpperBound = released.reduce((sum, row) => sum + row.affectedHosts, 0);

    return {
      signature: summary.signature,
      crashes,
      affectedHosts: Math.min(summary.affectedHosts, hostUpperBound),
      breakdowns: released,
    };
  };
}

function releasedSemvers(summary: DailyCrashSummary): ReadonlyArray<Version> {
  const parsed: Array<Version> = [];

  for (const row of summary.breakdowns) {
    const version = parseVersion(row.appVersion);

    if (version) parsed.push(version);
  }

  return parsed;
}

async function openIssue(
  day: string,
  summary: DailyCrashSummary,
  meta: EngMetadata,
  crashes: DailyCrashSource,
  tracker: CrashIssueTracker
): Promise<Outcome> {
  const frames = await crashes.sampleFrames(day, summary.signature);

  await tracker.create({
    id: crashIssueUuid(summary.signature),
    teamId: meta.teamId,
    stateId: meta.stateId,
    priority: priorityForHosts(summary.affectedHosts),
    title: formatCrashTitle(summary, frames),
    description: formatNewIssueDescription(day, summary, frames),
    labelIds: selectNewIssueLabels(meta, summary.breakdowns),
  });

  return "opened";
}

type ReopenDraft = { -readonly [K in keyof ReopenCrashIssueInput]: ReopenCrashIssueInput[K] };

async function handleClosedIssue(
  day: string,
  issue: TrackedCrashIssue,
  summary: DailyCrashSummary,
  meta: EngMetadata,
  tracker: CrashIssueTracker
): Promise<Outcome> {
  const newest = highestVersion(releasedSemvers(summary));
  const previous = highestVersion(extractRecordedVersions(issue));

  if (!newest || !previous || compareVersions(newest, previous) <= 0) return "skipped";

  const regressionId = meta.labels.get("Regression");

  if (!regressionId) throw new Error("Missing ENG Regression label");

  const hasRegression = issue.labels.some(
    (label) => label.id === regressionId || label.name === "Regression"
  );

  const candidatePriority = priorityForHosts(summary.affectedHosts);
  const update: ReopenDraft = { id: issue.id, stateId: meta.stateId };

  if (!hasRegression) update.addedLabelIds = [regressionId];

  if (isHigherPriority(candidatePriority, issue.priority)) update.priority = candidatePriority;

  await tracker.reopen(update);

  await tracker.comment({
    id: crashCommentUuid(issue.id, day),
    issueId: issue.id,
    body: formatRegressionComment(day, summary, newest.text, previous.text),
  });

  return "reopened";
}

async function syncSignature(
  day: string,
  summary: DailyCrashSummary,
  meta: EngMetadata,
  crashes: DailyCrashSource,
  tracker: CrashIssueTracker
): Promise<Outcome> {
  const existing = selectCanonicalIssue(await tracker.findBySignature(summary.signature));

  if (!existing) return openIssue(day, summary, meta, crashes, tracker);

  if (isClosedIssue(existing)) return handleClosedIssue(day, existing, summary, meta, tracker);

  if (hasDailyCount(existing, day)) return "skipped";

  await tracker.comment({
    id: crashCommentUuid(existing.id, day),
    issueId: existing.id,
    body: formatDailyComment(day, summary),
  });

  return "commented";
}

/** Reconciles one UTC day of anonymous Diagnostics crash counts with Linear ENG issues. */
export async function syncDailyCrashes({
  day,
  crashes,
  isReleased,
  tracker,
}: CrashSyncDeps): Promise<CrashSyncResult> {
  const summaries = await crashes.summaries(day);
  const counts = { opened: 0, commented: 0, reopened: 0, skipped: 0 };

  if (summaries.length === 0) return { day, ...counts };

  const filterReleased = createReleaseFilter(isReleased);
  const meta = await tracker.eng();

  for (const raw of summaries) {
    const summary = await filterReleased(raw);

    if (!summary) {
      counts.skipped += 1;
      continue;
    }

    const outcome = await syncSignature(day, summary, meta, crashes, tracker);

    counts[outcome] += 1;
  }

  return { day, ...counts };
}
