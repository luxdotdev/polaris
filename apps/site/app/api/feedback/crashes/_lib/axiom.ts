import { CrashSignature } from "@polaris/feedback";
import {
  AppVersion,
  ErrorTag,
  PLAUSIBILITY_BOUNDS,
  ProcessKind,
  TelemetryChannel,
} from "@polaris/telemetry";
import {
  aplColumn,
  datasetRef,
  queryApl,
  reportDay,
  type AxiomQueryConfig,
} from "@polaris/telemetry/query";
import { Schema } from "effect";

const DAY_MS = 24 * 60 * 60 * 1000;

const SUMMARY_LIMIT = 1_000;

const BREAKDOWN_LIMIT = 5_000;

/** Rolling UTC-day window matching `@polaris/telemetry`'s live plausibility age (8 days). */
export const CRASH_ROLLING_WINDOW_DAYS = Math.round(PLAUSIBILITY_BOUNDS.maxLiveAgeMs / DAY_MS);

const PositiveCount = Schema.Int.check(Schema.isGreaterThan(0));

const IsoDay = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

const IsoTimestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/)
);

const WindowSummaryRow = Schema.Struct({
  signature: CrashSignature,
  crashes: PositiveCount,
  affectedHosts: PositiveCount,
  firstSeen: IsoTimestamp,
  lastSeen: IsoTimestamp,
});

const VersionRow = Schema.Struct({
  signature: CrashSignature,
  appVersion: AppVersion,
  channel: TelemetryChannel,
  crashes: PositiveCount,
  affectedHosts: PositiveCount,
});

const DailyCountRow = Schema.Struct({
  signature: CrashSignature,
  day: IsoDay,
  crashes: PositiveCount,
  affectedHosts: PositiveCount,
  firstSeen: IsoTimestamp,
  lastSeen: IsoTimestamp,
});

const DailyBreakdownRow = Schema.Struct({
  signature: CrashSignature,
  day: IsoDay,
  appVersion: AppVersion,
  channel: TelemetryChannel,
  processKind: ProcessKind,
  tag: ErrorTag,
  crashes: PositiveCount,
  affectedHosts: PositiveCount,
});

export type CrashBreakdown = Omit<typeof DailyBreakdownRow.Type, "signature" | "day">;

export type VersionCrashCount = Omit<typeof VersionRow.Type, "signature">;

export interface DailyCrashBucket {
  readonly day: string;
  readonly crashes: number;
  readonly affectedHosts: number;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly breakdowns: ReadonlyArray<CrashBreakdown>;
}

export interface RollingCrashSummary {
  readonly signature: CrashSignature;
  readonly crashes: number;
  readonly affectedHosts: number;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly versions: ReadonlyArray<VersionCrashCount>;
  readonly days: ReadonlyArray<DailyCrashBucket>;
}

export interface RollingCrashSource {
  readonly summaries: (
    endDay: string,
    windowDays?: number
  ) => Promise<ReadonlyArray<RollingCrashSummary>>;
}

/** Last complete UTC calendar day (`YYYY-MM-DD`) before `now`. */
export function previousUtcDay(now: number): string {
  return new Date(now - DAY_MS).toISOString().slice(0, 10);
}

/** UTC `[startTime, endTime)` bounds covering `days` complete calendar days ending on `endDay`. */
export function rollingCrashWindow(endDay: string, days = CRASH_ROLLING_WINDOW_DAYS) {
  if (!Number.isInteger(days) || days < 1) throw new Error("Invalid rolling window days");
  const endDayStartMs = Date.parse(`${endDay}T00:00:00Z`);

  if (!Number.isFinite(endDayStartMs)) throw new Error("Invalid UTC day");
  const endMs = endDayStartMs + DAY_MS;
  const startMs = endMs - days * DAY_MS;

  return {
    startDay: new Date(startMs).toISOString().slice(0, 10),
    endDay,
    startTime: new Date(startMs).toISOString(),
    endTime: new Date(endMs).toISOString(),
  };
}

/** Window-level distinct Host and crash counts per Crash Signature; raw IDs never leave Axiom. */
export function rollingCrashCountsApl(dataset: string): string {
  return [
    datasetRef(dataset),
    `| extend signature = tostring(${aplColumn("crashSignature")}), crashReportId = tostring(${aplColumn("reportId")}), host = tostring(${aplColumn("installationId")})`,
    `| where isnotempty(signature) and isnotempty(crashReportId) and isnotempty(host)`,
    `| summarize ts = min(_time) by signature, crashReportId, host`,
    `| summarize crashes = count(), affectedHosts = dcount(host), firstSeen = min(ts), lastSeen = max(ts) by signature`,
    `| order by affectedHosts desc, crashes desc`,
    `| limit ${SUMMARY_LIMIT}`,
  ].join("\n");
}

/** Window-level distinct Host and crash counts per `(signature, appVersion, channel)`. */
export function rollingCrashVersionsApl(dataset: string): string {
  return [
    datasetRef(dataset),
    `| extend signature = tostring(${aplColumn("crashSignature")}), crashReportId = tostring(${aplColumn("reportId")}), host = tostring(${aplColumn("installationId")}), appVersion = tostring(${aplColumn("appVersion")}), channel = tostring(${aplColumn("channel")})`,
    `| where isnotempty(signature) and isnotempty(crashReportId) and isnotempty(host) and isnotempty(appVersion)`,
    `| summarize by signature, crashReportId, host, appVersion, channel`,
    `| summarize crashes = count(), affectedHosts = dcount(host) by signature, appVersion, channel`,
    `| order by signature asc, affectedHosts desc, crashes desc`,
    `| limit ${BREAKDOWN_LIMIT}`,
  ].join("\n");
}

/** Per-day distinct Host and crash counts per Crash Signature over the rolling window. */
export function rollingCrashDailyCountsApl(dataset: string): string {
  return [
    datasetRef(dataset),
    `| extend signature = tostring(${aplColumn("crashSignature")}), crashReportId = tostring(${aplColumn("reportId")}), host = tostring(${aplColumn("installationId")}), day = ${reportDay}`,
    `| where isnotempty(signature) and isnotempty(crashReportId) and isnotempty(host) and isnotempty(day)`,
    `| summarize ts = min(_time) by signature, day, crashReportId, host`,
    `| summarize crashes = count(), affectedHosts = dcount(host), firstSeen = min(ts), lastSeen = max(ts) by signature, day`,
    `| order by signature asc, day asc`,
    `| limit ${BREAKDOWN_LIMIT}`,
  ].join("\n");
}

/** Per-day version/channel/process/tag breakdowns without any Host IDs or stack frames. */
export function rollingCrashDailyBreakdownsApl(dataset: string): string {
  return [
    datasetRef(dataset),
    `| extend signature = tostring(${aplColumn("crashSignature")}), crashReportId = tostring(${aplColumn("reportId")}), host = tostring(${aplColumn("installationId")}), day = ${reportDay}, appVersion = tostring(${aplColumn("appVersion")}), channel = tostring(${aplColumn("channel")}), processKind = tostring(${aplColumn("processKind")}), tag = tostring(${aplColumn("tag")})`,
    `| where isnotempty(signature) and isnotempty(crashReportId) and isnotempty(host) and isnotempty(day) and isnotempty(appVersion)`,
    `| summarize by signature, day, crashReportId, host, appVersion, channel, processKind, tag`,
    `| summarize crashes = count(), affectedHosts = dcount(host) by signature, day, appVersion, channel, processKind, tag`,
    `| order by signature asc, day asc, affectedHosts desc, crashes desc`,
    `| limit ${BREAKDOWN_LIMIT}`,
  ].join("\n");
}

function groupByKey<T, K>(items: ReadonlyArray<T>, keyOf: (item: T) => K): Map<K, Array<T>> {
  const map = new Map<K, Array<T>>();

  for (const item of items) {
    const key = keyOf(item);
    const list = map.get(key) ?? [];

    list.push(item);
    map.set(key, list);
  }

  return map;
}

/** Reads anonymous rolling-window Crash Signature aggregates from Axiom (never stack frames). */
export function createAxiomCrashSource(config: AxiomQueryConfig): RollingCrashSource {
  const summaries = async (
    endDay: string,
    windowDays = CRASH_ROLLING_WINDOW_DAYS
  ): Promise<ReadonlyArray<RollingCrashSummary>> => {
    const { startTime, endTime } = rollingCrashWindow(endDay, windowDays);

    const [totals, versionRows, dailyRows, breakdownRows] = await Promise.all([
      queryApl(
        config,
        {
          apl: rollingCrashCountsApl(config.dataset),
          startTime,
          endTime,
          rowLimit: SUMMARY_LIMIT,
        },
        WindowSummaryRow
      ),
      queryApl(
        config,
        {
          apl: rollingCrashVersionsApl(config.dataset),
          startTime,
          endTime,
          rowLimit: BREAKDOWN_LIMIT,
        },
        VersionRow
      ),
      queryApl(
        config,
        {
          apl: rollingCrashDailyCountsApl(config.dataset),
          startTime,
          endTime,
          rowLimit: BREAKDOWN_LIMIT,
        },
        DailyCountRow
      ),
      queryApl(
        config,
        {
          apl: rollingCrashDailyBreakdownsApl(config.dataset),
          startTime,
          endTime,
          rowLimit: BREAKDOWN_LIMIT,
        },
        DailyBreakdownRow
      ),
    ]);

    const versionsBySig = groupByKey(versionRows, (row) => CrashSignature.make(row.signature));
    const dailyBySig = groupByKey(dailyRows, (row) => CrashSignature.make(row.signature));

    const breakdownsBySigDay = groupByKey(
      breakdownRows,
      (row) => `${CrashSignature.make(row.signature)}\0${row.day}`
    );

    return totals.map((total) => {
      const signature = CrashSignature.make(total.signature);

      const versions = (versionsBySig.get(signature) ?? []).map((row) => ({
        appVersion: row.appVersion,
        channel: row.channel,
        crashes: row.crashes,
        affectedHosts: row.affectedHosts,
      }));

      const days = (dailyBySig.get(signature) ?? [])
        .map((dayRow) => ({
          day: dayRow.day,
          crashes: dayRow.crashes,
          affectedHosts: dayRow.affectedHosts,
          firstSeen: dayRow.firstSeen,
          lastSeen: dayRow.lastSeen,
          breakdowns: (breakdownsBySigDay.get(`${signature}\0${dayRow.day}`) ?? []).map((row) => ({
            appVersion: row.appVersion,
            channel: row.channel,
            processKind: row.processKind,
            tag: row.tag,
            crashes: row.crashes,
            affectedHosts: row.affectedHosts,
          })),
        }))
        .sort((a, b) => a.day.localeCompare(b.day));

      return {
        signature,
        crashes: total.crashes,
        affectedHosts: total.affectedHosts,
        firstSeen: total.firstSeen,
        lastSeen: total.lastSeen,
        versions,
        days,
      };
    });
  };

  return { summaries };
}
