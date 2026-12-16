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
  quoteAplString,
  reportDay,
  TelemetryQueryError,
  type AxiomQueryConfig,
} from "@polaris/telemetry/query";
import { Schema } from "effect";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Most signatures reconciled per run, ordered by established Hosts; the rest wait (V-462). */
export const SUMMARY_LIMIT = 200;

const BREAKDOWN_LIMIT = 5_000;

/** An installation counts as a Host for filing once registered this many days (V-459). */
export const ESTABLISHED_MIN_AGE_DAYS = 7;

/** …and once it has sent live Usage Metrics on this many distinct days (V-459). */
export const ESTABLISHED_MIN_ACTIVE_DAYS = 3;

/** Days of live Reports read to find established installations. */
export const ESTABLISHED_LOOKBACK_DAYS = 30;

/** Rolling UTC-day window matching `@polaris/telemetry`'s live plausibility age (8 days). */
export const CRASH_ROLLING_WINDOW_DAYS = Math.round(PLAUSIBILITY_BOUNDS.maxLiveAgeMs / DAY_MS);

const PositiveCount = Schema.Int.check(Schema.isGreaterThan(0));

const IsoDay = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

const IsoTimestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/)
);

const HostCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const WindowSummaryRow = Schema.Struct({
  signature: CrashSignature,
  crashes: PositiveCount,
  affectedHosts: PositiveCount,
  establishedHosts: HostCount,
  firstSeen: IsoTimestamp,
  lastSeen: IsoTimestamp,
});

const VersionRow = Schema.Struct({
  signature: CrashSignature,
  appVersion: AppVersion,
  channel: TelemetryChannel,
  crashes: PositiveCount,
  affectedHosts: PositiveCount,
  establishedHosts: HostCount,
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
  /** Every installation that reported the crash; shown on issues, never trusted for filing. */
  readonly affectedHosts: number;
  /** Installations meeting the established floor; the only count that opens, reopens or prioritizes. */
  readonly establishedHosts: number;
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

export interface CrashQueryWindow {
  /** First instant of the crash window (inclusive). */
  readonly startTime: string;
  /** First instant after the crash window (exclusive). */
  readonly endTime: string;
  /** Last UTC day of the crash window (`YYYY-MM-DD`). */
  readonly endDay: string;
}

const aplDay = (iso: string) => `datetime(${iso})`;

const signatureFilter = (signatures: ReadonlyArray<CrashSignature>) =>
  `| where signature in (${signatures.map((s) => quoteAplString(s)).join(", ")})`;

/** Installations old and active enough to count as a Host when filing (V-459, V-463). */
export function establishedHostsApl(reportsDataset: string, endDay: string): string {
  const endMs = Date.parse(`${endDay}T00:00:00Z`);
  const latestRegistration = new Date(endMs - ESTABLISHED_MIN_AGE_DAYS * DAY_MS).toISOString();

  return [
    "let Established = ",
    datasetRef(reportsDataset),
    `| where ${aplColumn("origin")} == "live"`,
    `| extend registeredDay = todatetime(${aplColumn("registrationDay")}), receiptDay = tostring(${aplColumn("receivedDay")})`,
    `| where isnotnull(registeredDay) and registeredDay <= ${aplDay(latestRegistration)} and todatetime(receiptDay) >= registeredDay and todatetime(receiptDay) <= ${aplDay(`${endDay}T00:00:00Z`)}`,
    `| summarize receiptDays = dcount(receiptDay) by host = tostring(${aplColumn("installationId")})`,
    `| where receiptDays >= ${ESTABLISHED_MIN_ACTIVE_DAYS}`,
    "| project host, established = 1;",
  ].join("\n");
}

const crashRows = (dataset: string, window: CrashQueryWindow, extra: string) => [
  datasetRef(dataset),
  `| where _time >= ${aplDay(window.startTime)} and _time < ${aplDay(window.endTime)}`,
  `| extend signature = tostring(${aplColumn("crashSignature")}), crashReportId = tostring(${aplColumn("reportId")}), host = tostring(${aplColumn("installationId")})${extra}`,
];

/** Window-level crash counts per Crash Signature, all Hosts and established Hosts; IDs stay in Axiom. */
export function rollingCrashCountsApl(
  dataset: string,
  reportsDataset: string,
  window: CrashQueryWindow
): string {
  return [
    establishedHostsApl(reportsDataset, window.endDay),
    ...crashRows(dataset, window, ""),
    `| where isnotempty(signature) and isnotempty(crashReportId) and isnotempty(host)`,
    `| summarize ts = min(_time) by signature, crashReportId, host`,
    `| join kind=leftouter (Established) on host`,
    `| summarize crashes = count(), affectedHosts = dcount(host), establishedHosts = dcountif(host, established == 1), firstSeen = min(ts), lastSeen = max(ts) by signature`,
    `| order by establishedHosts desc, affectedHosts desc, crashes desc`,
    `| limit ${SUMMARY_LIMIT}`,
  ].join("\n");
}

/** Window-level counts per `(signature, appVersion, channel)` for the given signatures. */
export function rollingCrashVersionsApl(
  dataset: string,
  reportsDataset: string,
  window: CrashQueryWindow,
  signatures: ReadonlyArray<CrashSignature>
): string {
  return [
    establishedHostsApl(reportsDataset, window.endDay),
    ...crashRows(
      dataset,
      window,
      `, appVersion = tostring(${aplColumn("appVersion")}), channel = tostring(${aplColumn("channel")})`
    ),
    signatureFilter(signatures),
    `| where isnotempty(crashReportId) and isnotempty(host) and isnotempty(appVersion)`,
    `| summarize by signature, crashReportId, host, appVersion, channel`,
    `| join kind=leftouter (Established) on host`,
    `| summarize crashes = count(), affectedHosts = dcount(host), establishedHosts = dcountif(host, established == 1) by signature, appVersion, channel`,
    `| order by signature asc, establishedHosts desc, affectedHosts desc, crashes desc`,
    `| limit ${BREAKDOWN_LIMIT}`,
  ].join("\n");
}

/** Per-day distinct Host and crash counts for the given signatures. */
export function rollingCrashDailyCountsApl(
  dataset: string,
  window: CrashQueryWindow,
  signatures: ReadonlyArray<CrashSignature>
): string {
  return [
    ...crashRows(dataset, window, `, day = ${reportDay}`),
    signatureFilter(signatures),
    `| where isnotempty(crashReportId) and isnotempty(host) and isnotempty(day)`,
    `| summarize ts = min(_time) by signature, day, crashReportId, host`,
    `| summarize crashes = count(), affectedHosts = dcount(host), firstSeen = min(ts), lastSeen = max(ts) by signature, day`,
    `| order by signature asc, day asc`,
    `| limit ${BREAKDOWN_LIMIT}`,
  ].join("\n");
}

/** Per-day version/channel/process/tag breakdowns without any Host IDs or stack frames. */
export function rollingCrashDailyBreakdownsApl(
  dataset: string,
  window: CrashQueryWindow,
  signatures: ReadonlyArray<CrashSignature>
): string {
  return [
    ...crashRows(
      dataset,
      window,
      `, day = ${reportDay}, appVersion = tostring(${aplColumn("appVersion")}), channel = tostring(${aplColumn("channel")}), processKind = tostring(${aplColumn("processKind")}), tag = tostring(${aplColumn("tag")})`
    ),
    signatureFilter(signatures),
    `| where isnotempty(crashReportId) and isnotempty(host) and isnotempty(day) and isnotempty(appVersion)`,
    `| summarize by signature, day, crashReportId, host, appVersion, channel, processKind, tag`,
    `| summarize crashes = count(), affectedHosts = dcount(host) by signature, day, appVersion, channel, processKind, tag`,
    `| order by signature asc, day asc, affectedHosts desc, crashes desc`,
    `| limit ${BREAKDOWN_LIMIT}`,
  ].join("\n");
}

/**
 * Runs `query` over `signatures`, halving any batch that reaches Axiom's row cap (V-462).
 * A single signature that still reaches it is dropped and reported, never failing the run.
 */
export async function queryInBatches<A>(
  signatures: ReadonlyArray<CrashSignature>,
  query: (batch: ReadonlyArray<CrashSignature>) => Promise<ReadonlyArray<A>>,
  dropped: Set<CrashSignature>
): Promise<ReadonlyArray<A>> {
  if (signatures.length === 0) return [];

  try {
    return await query(signatures);
  } catch (error) {
    const atCap =
      error instanceof TelemetryQueryError && error.message === "Axiom reached the result cap";

    if (!atCap) throw error;
    const [only] = signatures;

    if (signatures.length === 1 && only) {
      dropped.add(only);

      return [];
    }

    const middle = Math.ceil(signatures.length / 2);
    const left = await queryInBatches(signatures.slice(0, middle), query, dropped);
    const right = await queryInBatches(signatures.slice(middle), query, dropped);

    return [...left, ...right];
  }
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

export interface CrashSourceConfig extends AxiomQueryConfig {
  /** Product Telemetry Reports dataset, read only to decide which installations are established. */
  readonly reportsDataset: string;
}

/** Reads anonymous rolling-window Crash Signature aggregates from Axiom (never stack frames). */
export function createAxiomCrashSource(config: CrashSourceConfig): RollingCrashSource {
  const summaries = async (
    endDay: string,
    windowDays = CRASH_ROLLING_WINDOW_DAYS
  ): Promise<ReadonlyArray<RollingCrashSummary>> => {
    const crashWindow = rollingCrashWindow(endDay, windowDays);
    const window: CrashQueryWindow = { ...crashWindow, endDay };

    const lookbackStart = new Date(
      Date.parse(window.endTime) - ESTABLISHED_LOOKBACK_DAYS * DAY_MS
    ).toISOString();

    const span = { startTime: lookbackStart, endTime: window.endTime };
    const crashSpan = { startTime: window.startTime, endTime: window.endTime };

    // The APL limit is below the row cap on purpose: this list is truncated by rank, not by accident.
    const totals = await queryApl(
      config,
      {
        apl: rollingCrashCountsApl(config.dataset, config.reportsDataset, window),
        ...span,
        rowLimit: SUMMARY_LIMIT + 1,
      },
      WindowSummaryRow
    );

    const signatures = totals.map((row) => CrashSignature.make(row.signature));
    const dropped = new Set<CrashSignature>();

    const detail = <A>(
      apl: (batch: ReadonlyArray<CrashSignature>) => string,
      schema: Schema.Codec<A>,
      range: typeof span
    ) =>
      queryInBatches(
        signatures,
        (batch) =>
          queryApl(config, { apl: apl(batch), ...range, rowLimit: BREAKDOWN_LIMIT }, schema),
        dropped
      );

    const [versionRows, dailyRows, breakdownRows] = await Promise.all([
      detail(
        (batch) => rollingCrashVersionsApl(config.dataset, config.reportsDataset, window, batch),
        VersionRow,
        span
      ),
      detail(
        (batch) => rollingCrashDailyCountsApl(config.dataset, window, batch),
        DailyCountRow,
        crashSpan
      ),
      detail(
        (batch) => rollingCrashDailyBreakdownsApl(config.dataset, window, batch),
        DailyBreakdownRow,
        crashSpan
      ),
    ]);

    const versionsBySig = groupByKey(versionRows, (row) => CrashSignature.make(row.signature));
    const dailyBySig = groupByKey(dailyRows, (row) => CrashSignature.make(row.signature));

    const breakdownsBySigDay = groupByKey(
      breakdownRows,
      (row) => `${CrashSignature.make(row.signature)}\0${row.day}`
    );

    return totals.flatMap((total) => {
      const signature = CrashSignature.make(total.signature);

      if (dropped.has(signature)) return [];

      const versions = (versionsBySig.get(signature) ?? []).map((row) => ({
        appVersion: row.appVersion,
        channel: row.channel,
        crashes: row.crashes,
        affectedHosts: row.affectedHosts,
        establishedHosts: row.establishedHosts,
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

      return [
        {
          signature,
          crashes: total.crashes,
          affectedHosts: total.affectedHosts,
          establishedHosts: total.establishedHosts,
          firstSeen: total.firstSeen,
          lastSeen: total.lastSeen,
          versions,
          days,
        },
      ];
    });
  };

  return { summaries };
}
