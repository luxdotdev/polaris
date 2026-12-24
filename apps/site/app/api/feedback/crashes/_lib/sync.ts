import type { ProcessKind, TelemetryChannel } from "@polaris/telemetry";
import { compareVersions, parseVersion, type Version } from "../../../update/_lib/version";
import {
  CRASH_ROLLING_WINDOW_DAYS,
  rollingCrashWindow,
  type CrashBreakdown,
  type CrashRegistration,
  type DailyCrashBucket,
  type RollingCrashSource,
  type RollingCrashSummary,
  type VersionCrashCount,
} from "./axiom";
import {
  crashCommentUuid,
  crashIssueUuid,
  extractDailyWatermarks,
  extractRecordedVersions,
  formatCrashTitle,
  formatDailyComment,
  formatNewIssueDescription,
  formatRegressionComment,
  highestVersion,
  isClosedIssue,
  isHigherPriority,
  isReleaseVersion,
  needsDayReconciliation,
  priorityForHosts,
  type DailyWatermark,
  type TrackedCrashIssue,
} from "./format";
import type { CrashIssueTracker, EngMetadata, ReopenCrashIssueInput } from "./linear";

/** Minimum established Hosts on published Releases before opening an issue (V-448, V-459). */
export const MIN_HOSTS_TO_OPEN = 3;

/** Minimum established Hosts on strictly newer published Releases before reopening (V-448, V-463). */
export const MIN_HOSTS_TO_REOPEN = 3;

/** Distinct registration days those Hosts must span, so one day's batch can't file (V-487). */
export const MIN_REGISTRATION_DAYS = 3;

/** Maximum issues opened per UTC day (V-448). */
export const MAX_ISSUES_OPENED_PER_DAY = 7;

/** Maximum issues reopened per UTC day; neither budget can spend the other's (V-487). */
export const MAX_ISSUES_REOPENED_PER_DAY = 3;

export type ReleaseCheck = (entry: {
  readonly channel: TelemetryChannel;
  readonly appVersion: string;
}) => Promise<boolean>;

export type IssueWrite = "opened" | "reopened";

/** Counts opens and reopens separately. */
export interface DailyIssueBudget {
  readonly consume: (write: IssueWrite, day: string, limit: number) => Promise<boolean>;
}

export interface CrashSyncDeps {
  readonly day: string;
  readonly windowDays?: number;
  readonly minHostsToOpen?: number;
  readonly minHostsToReopen?: number;
  readonly maxOpenedPerDay?: number;
  readonly maxReopenedPerDay?: number;
  readonly issueBudget?: DailyIssueBudget;
  readonly crashes: RollingCrashSource;
  readonly isReleased: ReleaseCheck;
  readonly tracker: CrashIssueTracker;
}

export interface CrashSyncResult {
  readonly day: string;
  readonly windowDays: number;
  readonly opened: number;
  readonly commented: number;
  readonly reopened: number;
  readonly skipped: number;
}

type Outcome = "opened" | "commented" | "reopened" | "skipped";

interface SyncContext {
  readonly runDay: string;
  readonly startDay: string;
  readonly endDay: string;
  readonly minHostsToOpen: number;
  readonly minHostsToReopen: number;
  readonly maxOpenedPerDay: number;
  readonly maxReopenedPerDay: number;
  readonly issueBudget: DailyIssueBudget;
  readonly meta: EngMetadata;
  readonly tracker: CrashIssueTracker;
}

const PROCESS_LABELS: Readonly<Record<ProcessKind, string>> = {
  daemon: "Daemon",
  client: "Desktop",
};

function createMemoryIssueBudget(): DailyIssueBudget {
  const counts = new Map<string, number>();

  return {
    consume: async (write, day, limit) => {
      const key = `${write}:${day}`;
      const current = counts.get(key) ?? 0;

      if (current >= limit) return false;
      counts.set(key, current + 1);

      return true;
    },
  };
}

function selectNewIssueLabels(
  meta: EngMetadata,
  summary: RollingCrashSummary
): ReadonlyArray<string> {
  const names = new Set<string>(["Crash"]);
  const processes = new Set(summary.days.flatMap((d) => d.breakdowns.map((r) => r.processKind)));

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

function maxOf<K extends "affectedHosts" | "establishedHosts">(
  rows: ReadonlyArray<Readonly<Record<K, number>>>,
  key: K
): number {
  let best = 0;

  for (const row of rows) {
    if (row[key] > best) best = row[key];
  }

  return best;
}

const maxHosts = (rows: ReadonlyArray<{ readonly affectedHosts: number }>) =>
  maxOf(rows, "affectedHosts");

const registrationDays = (rows: ReadonlyArray<CrashRegistration>): number =>
  new Set(rows.map((row) => row.day)).size;

function filterDayBucket(
  bucket: DailyCrashBucket,
  isAllowed: (channel: TelemetryChannel, appVersion: string) => boolean
): DailyCrashBucket | null {
  const released = bucket.breakdowns.filter((row) => isAllowed(row.channel, row.appVersion));

  if (released.length === 0) return null;

  if (released.length === bucket.breakdowns.length) return bucket;

  return {
    day: bucket.day,
    crashes: released.reduce((sum, row) => sum + row.crashes, 0),
    affectedHosts: Math.min(bucket.affectedHosts, maxHosts(released)),
    firstSeen: bucket.firstSeen,
    lastSeen: bucket.lastSeen,
    breakdowns: released,
    truncated: bucket.truncated,
  };
}

function collectVersionPairs(summary: RollingCrashSummary) {
  const pairs = new Map<string, { channel: TelemetryChannel; appVersion: string }>();

  for (const row of summary.versions) {
    pairs.set(`${row.channel}:${row.appVersion}`, {
      channel: row.channel,
      appVersion: row.appVersion,
    });
  }

  for (const bucket of summary.days) {
    for (const row of bucket.breakdowns) {
      pairs.set(`${row.channel}:${row.appVersion}`, {
        channel: row.channel,
        appVersion: row.appVersion,
      });
    }
  }

  return pairs;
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

  return async (summary: RollingCrashSummary): Promise<RollingCrashSummary | null> => {
    const pairs = collectVersionPairs(summary);
    const allowed = new Set<string>();

    for (const [key, pair] of pairs) {
      if (await check(pair.channel, pair.appVersion)) allowed.add(key);
    }

    if (allowed.size === 0) return null;

    const isAllowed = (channel: TelemetryChannel, appVersion: string) =>
      allowed.has(`${channel}:${appVersion}`);

    const versions = summary.versions.filter((row) => isAllowed(row.channel, row.appVersion));

    const days = summary.days
      .map((bucket) => filterDayBucket(bucket, isAllowed))
      .filter((bucket): bucket is DailyCrashBucket => bucket !== null);

    const [firstDay] = days;

    if (versions.length === 0 || !firstDay) return null;

    const registrations = summary.registrations.filter((row) =>
      isAllowed(row.channel, row.appVersion)
    );

    if (allowed.size === pairs.size) return { ...summary, registrations };

    const firstSeen = days.reduce(
      (min, d) => (d.firstSeen < min ? d.firstSeen : min),
      firstDay.firstSeen
    );

    const lastSeen = days.reduce(
      (max, d) => (d.lastSeen > max ? d.lastSeen : max),
      firstDay.lastSeen
    );

    return {
      signature: summary.signature,
      crashes: days.reduce((sum, d) => sum + d.crashes, 0),
      affectedHosts: Math.min(summary.affectedHosts, maxHosts(versions)),
      establishedHosts: Math.min(summary.establishedHosts, maxOf(versions, "establishedHosts")),
      registrations,
      weight: summary.weight,
      firstSeen,
      lastSeen,
      versions,
      days,
    };
  };
}

async function openIssue(summary: RollingCrashSummary, ctx: SyncContext): Promise<Outcome> {
  if (summary.establishedHosts < ctx.minHostsToOpen) return "skipped";

  if (registrationDays(summary.registrations) < MIN_REGISTRATION_DAYS) return "skipped";

  if (!(await ctx.issueBudget.consume("opened", ctx.runDay, ctx.maxOpenedPerDay))) return "skipped";

  const created = await ctx.tracker.create({
    id: crashIssueUuid(summary.signature),
    teamId: ctx.meta.teamId,
    stateId: ctx.meta.stateId,
    priority: priorityForHosts(summary.establishedHosts),
    title: formatCrashTitle(summary),
    description: formatNewIssueDescription(ctx.startDay, ctx.endDay, summary),
    labelIds: selectNewIssueLabels(ctx.meta, summary),
  });

  for (const bucket of summary.days) {
    await ctx.tracker.comment({
      id: crashCommentUuid(created.id, bucket.day),
      issueId: created.id,
      body: formatDailyComment(bucket.day, bucket),
    });
  }

  return "opened";
}

function strictlyNewerVersions<A extends Pick<VersionCrashCount, "appVersion">>(
  versions: ReadonlyArray<A>,
  previous: Version
): ReadonlyArray<A> {
  return versions.filter((row) => {
    const parsed = parseVersion(row.appVersion);

    return parsed !== null && compareVersions(parsed, previous) > 0;
  });
}

function hasNewerVersion(breakdowns: ReadonlyArray<CrashBreakdown>, previous: Version): boolean {
  return breakdowns.some((row) => {
    const parsed = parseVersion(row.appVersion);

    return parsed !== null && compareVersions(parsed, previous) > 0;
  });
}

async function upsertDayComment(
  issueId: string,
  day: string,
  body: string,
  watermark: DailyWatermark | undefined,
  tracker: CrashIssueTracker
): Promise<void> {
  if (watermark?.commentId) {
    await tracker.updateComment({ id: watermark.commentId, body });
  } else {
    await tracker.comment({ id: crashCommentUuid(issueId, day), issueId, body });
  }
}

async function reconcileDayComment(
  issue: TrackedCrashIssue,
  bucket: DailyCrashBucket,
  watermark: DailyWatermark | undefined,
  tracker: CrashIssueTracker
): Promise<boolean> {
  if (!needsDayReconciliation(bucket, watermark)) return false;
  const body = formatDailyComment(bucket.day, bucket, watermark?.regressionBanner ?? null);

  await upsertDayComment(issue.id, bucket.day, body, watermark, tracker);

  return true;
}

async function postRegressionComments(
  issue: TrackedCrashIssue,
  summary: RollingCrashSummary,
  previous: Version,
  newest: Version,
  tracker: CrashIssueTracker
): Promise<void> {
  const watermarks = extractDailyWatermarks(summary.signature, issue);

  const regressionDays = summary.days.filter((bucket) =>
    hasNewerVersion(bucket.breakdowns, previous)
  );

  const latestDay = regressionDays[regressionDays.length - 1]?.day;

  for (const bucket of regressionDays) {
    const existingMark = watermarks.get(bucket.day);

    if (bucket.day === latestDay) {
      const body = formatRegressionComment(bucket.day, bucket, newest.text, previous.text);

      await upsertDayComment(issue.id, bucket.day, body, existingMark, tracker);
    } else {
      await reconcileDayComment(issue, bucket, existingMark, tracker);
    }
  }
}

type ReopenDraft = { -readonly [K in keyof ReopenCrashIssueInput]: ReopenCrashIssueInput[K] };

async function handleClosedIssue(
  issue: TrackedCrashIssue,
  summary: RollingCrashSummary,
  ctx: SyncContext
): Promise<Outcome> {
  if (issue.state.type === "canceled") return "skipped";

  const previous = highestVersion(extractRecordedVersions(summary.signature, issue));

  if (!previous) return "skipped";

  const newer = strictlyNewerVersions(summary.versions, previous);

  if (newer.length === 0) return "skipped";

  const newerHosts =
    newer.length === summary.versions.length
      ? summary.establishedHosts
      : Math.min(summary.establishedHosts, maxOf(newer, "establishedHosts"));

  if (newerHosts < ctx.minHostsToReopen) return "skipped";

  const newerRegistrations = strictlyNewerVersions(summary.registrations, previous);

  if (registrationDays(newerRegistrations) < MIN_REGISTRATION_DAYS) return "skipped";

  const newest = highestVersion(
    newer.map((row) => parseVersion(row.appVersion)).filter((v): v is Version => v !== null)
  );

  if (!newest) return "skipped";

  const regressionId = ctx.meta.labels.get("Regression");

  if (!regressionId) throw new Error("Missing ENG Regression label");

  const hasRegression = issue.labels.some(
    (label) => label.id === regressionId || label.name === "Regression"
  );

  if (!(await ctx.issueBudget.consume("reopened", ctx.runDay, ctx.maxReopenedPerDay)))
    return "skipped";

  const candidatePriority = priorityForHosts(newerHosts);
  const update: ReopenDraft = { id: issue.id, stateId: ctx.meta.stateId };

  if (!hasRegression) update.addedLabelIds = [regressionId];

  if (isHigherPriority(candidatePriority, issue.priority)) update.priority = candidatePriority;

  await ctx.tracker.reopen(update);
  await postRegressionComments(issue, summary, previous, newest, ctx.tracker);

  return "reopened";
}

async function handleOpenIssue(
  issue: TrackedCrashIssue,
  summary: RollingCrashSummary,
  tracker: CrashIssueTracker
): Promise<Outcome> {
  const watermarks = extractDailyWatermarks(summary.signature, issue);
  let changed = false;

  for (const bucket of summary.days) {
    if (await reconcileDayComment(issue, bucket, watermarks.get(bucket.day), tracker)) {
      changed = true;
    }
  }

  return changed ? "commented" : "skipped";
}

async function syncSignature(summary: RollingCrashSummary, ctx: SyncContext): Promise<Outcome> {
  const existing = await ctx.tracker.findCanonical(summary.signature);

  if (!existing) return openIssue(summary, ctx);

  if (isClosedIssue(existing)) return handleClosedIssue(existing, summary, ctx);

  return handleOpenIssue(existing, summary, ctx.tracker);
}

/** Reconciles a rolling UTC window of anonymous Diagnostics crash counts with Linear ENG issues. */
export async function syncDailyCrashes({
  day,
  windowDays = CRASH_ROLLING_WINDOW_DAYS,
  minHostsToOpen = MIN_HOSTS_TO_OPEN,
  minHostsToReopen = MIN_HOSTS_TO_REOPEN,
  maxOpenedPerDay = MAX_ISSUES_OPENED_PER_DAY,
  maxReopenedPerDay = MAX_ISSUES_REOPENED_PER_DAY,
  issueBudget = createMemoryIssueBudget(),
  crashes,
  isReleased,
  tracker,
}: CrashSyncDeps): Promise<CrashSyncResult> {
  const { startDay, endDay } = rollingCrashWindow(day, windowDays);
  const tracked = await tracker.signatures();

  const rawSummaries = await crashes.summaries({
    endDay: day,
    windowDays,
    minHostsToOpen,
    minRegistrationDays: MIN_REGISTRATION_DAYS,
    tracked,
  });

  const counts = { opened: 0, commented: 0, reopened: 0, skipped: 0 };

  if (rawSummaries.length === 0) return { day, windowDays, ...counts };

  const filterReleased = createReleaseFilter(isReleased);
  const meta = await tracker.eng();
  const released: Array<RollingCrashSummary> = [];

  for (const raw of rawSummaries) {
    const filtered = await filterReleased(raw);

    if (filtered) released.push(filtered);
    else counts.skipped += 1;
  }

  // Weight first: registration days take time to collect, and many signatures split a Host's vote.
  released.sort(
    (a, b) =>
      b.weight - a.weight ||
      b.establishedHosts - a.establishedHosts ||
      b.affectedHosts - a.affectedHosts ||
      b.crashes - a.crashes
  );

  const ctx: SyncContext = {
    runDay: day,
    startDay,
    endDay,
    minHostsToOpen,
    minHostsToReopen,
    maxOpenedPerDay,
    maxReopenedPerDay,
    issueBudget,
    meta,
    tracker,
  };

  for (const summary of released) {
    const outcome = await syncSignature(summary, ctx);

    counts[outcome] += 1;
  }

  return { day, windowDays, ...counts };
}
