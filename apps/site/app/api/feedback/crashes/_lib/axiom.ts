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

/** Most signatures without an issue considered per run, by weight (V-462, V-489). */
export const SUMMARY_LIMIT = 200;

const BREAKDOWN_LIMIT = 5_000;

/** Signatures counted per Host; ingest's 5 crash stacks a day keep a Host far below it. */
const HOST_SIGNATURES = 1_000;

/** Signatures named in one query's filter. */
const SIGNATURE_BATCH = 200;

/** Rows kept, most Hosts first, for a signature that alone reaches the row cap (V-488). */
export const TRUNCATED_LIMIT = 100;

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

const WeightRow = Schema.Struct({
  signature: CrashSignature,
  weight: Schema.Finite.check(Schema.isGreaterThan(0)),
});

const VersionRow = Schema.Struct({
  signature: CrashSignature,
  appVersion: AppVersion,
  channel: TelemetryChannel,
  crashes: PositiveCount,
  affectedHosts: PositiveCount,
  establishedHosts: HostCount,
});

/** `key` is `signature|channel|appVersion`; `registered` is a UTC day number, never an ID. */
const RegistrationRow = Schema.Struct({
  key: Schema.String,
  registered: Schema.Int,
  hosts: PositiveCount,
});

const RegistrationKey = Schema.Tuple([CrashSignature, TelemetryChannel, AppVersion]);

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

/** A UTC day on which an established installation that reported this version was registered. */
export interface CrashRegistration {
  readonly appVersion: string;
  readonly channel: TelemetryChannel;
  readonly day: number;
}

export interface DailyCrashBucket {
  readonly day: string;
  readonly crashes: number;
  readonly affectedHosts: number;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly breakdowns: ReadonlyArray<CrashBreakdown>;
  /** True when only the rows with the most Hosts were kept; the day's totals are still complete. */
  readonly truncated: boolean;
}

export interface RollingCrashSummary {
  readonly signature: CrashSignature;
  readonly crashes: number;
  /** Every installation that reported the crash; shown on issues, never trusted for filing. */
  readonly affectedHosts: number;
  /** Installations meeting the established floor; the only count that opens, reopens or prioritizes. */
  readonly establishedHosts: number;
  /** Registration days behind `establishedHosts`; filing needs several distinct ones (V-487). */
  readonly registrations: ReadonlyArray<CrashRegistration>;
  /**
   * Orders filing, never allows it (V-489): one point per registration day behind the crash, divided
   * by how many signatures that day's most focused installation reported. 0 when none is established.
   */
  readonly weight: number;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly versions: ReadonlyArray<VersionCrashCount>;
  readonly days: ReadonlyArray<DailyCrashBucket>;
}

/** A Crash Signature that already has a cron-owned issue. */
export interface TrackedSignature {
  readonly signature: CrashSignature;
  /** Canceled by a person, so the cron leaves it alone. */
  readonly canceled: boolean;
}

export interface CrashSummaryRequest {
  readonly endDay: string;
  readonly windowDays: number;
  /** Fewest established Hosts a signature without an issue needs to be returned. */
  readonly minHostsToOpen: number;
  /** Fewest days those Hosts must have registered on. */
  readonly minRegistrationDays: number;
  /** Every one that isn't canceled is returned if it crashed in the window, whatever its rank. */
  readonly tracked: ReadonlyArray<TrackedSignature>;
}

export interface RollingCrashSource {
  readonly summaries: (request: CrashSummaryRequest) => Promise<ReadonlyArray<RollingCrashSummary>>;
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
export function establishedHostsApl(
  reportsDataset: string,
  endDay: string,
  project = "host"
): string {
  const endMs = Date.parse(`${endDay}T00:00:00Z`);
  const latestRegistration = new Date(endMs - ESTABLISHED_MIN_AGE_DAYS * DAY_MS).toISOString();

  return [
    "let Established = ",
    datasetRef(reportsDataset),
    `| where ${aplColumn("origin")} == "live"`,
    `| extend registeredDay = todatetime(${aplColumn("registrationDay")}), receiptDay = tostring(${aplColumn("receivedDay")})`,
    `| where isnotnull(registeredDay) and registeredDay <= ${aplDay(latestRegistration)} and todatetime(receiptDay) >= registeredDay and todatetime(receiptDay) <= ${aplDay(`${endDay}T00:00:00Z`)}`,
    // Axiom's max produces a number, so registration days are aggregated as UTC day numbers.
    `| summarize receiptDays = dcount(receiptDay), registered = max(datetime_diff("day", registeredDay, datetime(1970-01-01))) by host = tostring(${aplColumn("installationId")})`,
    `| where receiptDays >= ${ESTABLISHED_MIN_ACTIVE_DAYS}`,
    `| project ${project};`,
  ].join("\n");
}

const crashRows = (dataset: string, window: CrashQueryWindow, extra: string) => [
  datasetRef(dataset),
  `| where _time >= ${aplDay(window.startTime)} and _time < ${aplDay(window.endTime)}`,
  `| extend signature = tostring(${aplColumn("crashSignature")}), crashReportId = tostring(${aplColumn("reportId")}), host = tostring(${aplColumn("installationId")})${extra}`,
];

/**
 * Weights signatures by the established Hosts behind them, each Host sharing one vote between the
 * signatures it reported (V-489). A union matches the Hosts, as in `crashRegistrationsApl`.
 */
const weightRows = (dataset: string, reportsDataset: string, window: CrashQueryWindow) => [
  establishedHostsApl(reportsDataset, window.endDay, 'host, registered, signature = ""'),
  ...crashRows(dataset, window, ""),
  `| where isnotempty(signature) and isnotempty(crashReportId) and isnotempty(host)`,
  `| project host, registered = -1, signature`,
  `| union (Established)`,
  `| summarize registered = max(registered), reported = dcountif(signature, isnotempty(signature)), signatures = make_set(signature, ${HOST_SIGNATURES}) by host`,
  `| where registered >= 0 and reported > 0`,
  `| extend share = 1.0 / reported`,
  `| mv-expand signatures`,
  `| extend signature = tostring(signatures)`,
  `| where isnotempty(signature)`,
];

const weightBySignature = [
  `| summarize hosts = count(), share = max(share) by signature, registered`,
  `| summarize establishedHosts = sum(hosts), registrationDays = count(), weight = sum(share) by signature`,
];

/** The heaviest signatures that could open an issue; IDs stay in Axiom. */
export function rankedCrashWeightsApl(
  dataset: string,
  reportsDataset: string,
  window: CrashQueryWindow,
  floor: Pick<CrashSummaryRequest, "minHostsToOpen" | "minRegistrationDays">,
  limit: number
): string {
  return [
    ...weightRows(dataset, reportsDataset, window),
    ...weightBySignature,
    `| where establishedHosts >= ${floor.minHostsToOpen} and registrationDays >= ${floor.minRegistrationDays}`,
    `| order by weight desc, establishedHosts desc, signature asc`,
    `| limit ${limit}`,
  ].join("\n");
}

/** Weights of the given signatures, with no floor and no ranking. */
export function crashWeightsApl(
  dataset: string,
  reportsDataset: string,
  window: CrashQueryWindow,
  signatures: ReadonlyArray<CrashSignature>
): string {
  return [
    ...weightRows(dataset, reportsDataset, window),
    signatureFilter(signatures),
    ...weightBySignature,
    `| limit ${BREAKDOWN_LIMIT}`,
  ].join("\n");
}

/** Window-level counts for the given signatures. */
export function crashCountsApl(
  dataset: string,
  reportsDataset: string,
  window: CrashQueryWindow,
  signatures: ReadonlyArray<CrashSignature>
): string {
  return [
    establishedHostsApl(reportsDataset, window.endDay),
    ...crashRows(dataset, window, ""),
    signatureFilter(signatures),
    `| where isnotempty(signature) and isnotempty(crashReportId) and isnotempty(host)`,
    `| summarize ts = min(_time) by signature, crashReportId, host`,
    `| extend established = host in (Established)`,
    `| summarize crashes = count(), affectedHosts = dcount(host), establishedHosts = dcountif(host, established), firstSeen = min(ts), lastSeen = max(ts) by signature`,
    `| limit ${BREAKDOWN_LIMIT}`,
  ].join("\n");
}

/** Window-level counts per `(signature, appVersion, channel)` for the given signatures. */
export function rollingCrashVersionsApl(
  dataset: string,
  reportsDataset: string,
  window: CrashQueryWindow,
  signatures: ReadonlyArray<CrashSignature>,
  limit = BREAKDOWN_LIMIT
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
    `| extend established = host in (Established)`,
    `| summarize crashes = count(), affectedHosts = dcount(host), establishedHosts = dcountif(host, established) by signature, appVersion, channel`,
    `| order by signature asc, establishedHosts desc, affectedHosts desc, crashes desc`,
    `| limit ${limit}`,
  ].join("\n");
}

/**
 * Registration days of the established Hosts behind each signature and version. The Host IDs are
 * matched by a union, since a join drops rows past Axiom's limit without failing.
 */
export function crashRegistrationsApl(
  dataset: string,
  reportsDataset: string,
  window: CrashQueryWindow,
  signatures: ReadonlyArray<CrashSignature>,
  limit = BREAKDOWN_LIMIT
): string {
  return [
    establishedHostsApl(reportsDataset, window.endDay, 'host, registered, key = ""'),
    ...crashRows(
      dataset,
      window,
      `, appVersion = tostring(${aplColumn("appVersion")}), channel = tostring(${aplColumn("channel")})`
    ),
    signatureFilter(signatures),
    `| where isnotempty(crashReportId) and isnotempty(host) and isnotempty(appVersion)`,
    `| project host, registered = -1, key = strcat(signature, "|", channel, "|", appVersion)`,
    `| union (Established)`,
    `| summarize registered = max(registered), keys = make_set(key) by host`,
    `| where registered >= 0`,
    `| mv-expand keys`,
    `| extend key = tostring(keys)`,
    `| where isnotempty(key)`,
    `| summarize hosts = count() by key, registered`,
    `| order by hosts desc, key asc, registered asc`,
    `| limit ${limit}`,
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
  signatures: ReadonlyArray<CrashSignature>,
  limit = BREAKDOWN_LIMIT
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
    `| limit ${limit}`,
  ].join("\n");
}

/**
 * Runs `query` over `signatures`, halving any batch that reaches Axiom's row cap (V-462).
 * A single signature that still reaches it goes to `truncated`, never failing the run (V-488).
 */
export async function queryInBatches<A>(
  signatures: ReadonlyArray<CrashSignature>,
  query: (batch: ReadonlyArray<CrashSignature>) => Promise<ReadonlyArray<A>>,
  truncated: (signature: CrashSignature) => Promise<ReadonlyArray<A>>
): Promise<ReadonlyArray<A>> {
  if (signatures.length === 0) return [];

  try {
    return await query(signatures);
  } catch (error) {
    const atCap =
      error instanceof TelemetryQueryError && error.message === "Axiom reached the result cap";

    if (!atCap) throw error;
    const [only] = signatures;

    if (signatures.length === 1 && only) return truncated(only);

    const middle = Math.ceil(signatures.length / 2);
    const left = await queryInBatches(signatures.slice(0, middle), query, truncated);
    const right = await queryInBatches(signatures.slice(middle), query, truncated);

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

interface QuerySpan {
  readonly startTime: string;
  readonly endTime: string;
}

type SummaryRow = typeof WindowSummaryRow.Encoded & { readonly weight: number };

function chunk<T>(items: ReadonlyArray<T>, size: number): ReadonlyArray<ReadonlyArray<T>> {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size)
  );
}

/** Totals for every tracked signature, then the heaviest ones that have no issue yet. */
async function loadTotals(
  config: CrashSourceConfig,
  window: CrashQueryWindow,
  span: QuerySpan,
  request: CrashSummaryRequest
): Promise<ReadonlyArray<SummaryRow>> {
  const { dataset, reportsDataset } = config;
  const known = new Set(request.tracked.map((entry) => entry.signature));

  const followed = request.tracked
    .filter((entry) => !entry.canceled)
    .map((entry) => entry.signature);

  // Room for every known signature, so ones that already have an issue never use up a place.
  const limit = Math.min(SUMMARY_LIMIT + known.size, BREAKDOWN_LIMIT - 1);

  const ranked = await queryApl(
    config,
    {
      apl: rankedCrashWeightsApl(dataset, reportsDataset, window, request, limit),
      ...span,
      rowLimit: limit + 1,
    },
    WeightRow
  );

  const candidates = ranked
    .filter((row) => !known.has(CrashSignature.make(row.signature)))
    .slice(0, SUMMARY_LIMIT);

  const weights = new Map(candidates.map((row) => [row.signature, row.weight]));
  const wanted = { ...span, rowLimit: BREAKDOWN_LIMIT };

  for (const batch of chunk(followed, SIGNATURE_BATCH)) {
    const apl = crashWeightsApl(dataset, reportsDataset, window, batch);

    for (const row of await queryApl(config, { apl, ...wanted }, WeightRow))
      weights.set(row.signature, row.weight);
  }

  const signatures = [...followed, ...candidates.map((row) => CrashSignature.make(row.signature))];
  const totals: Array<SummaryRow> = [];

  for (const batch of chunk(signatures, SIGNATURE_BATCH)) {
    const apl = crashCountsApl(dataset, reportsDataset, window, batch);

    for (const row of await queryApl(config, { apl, ...wanted }, WindowSummaryRow))
      totals.push({ ...row, weight: weights.get(row.signature) ?? 0 });
  }

  return totals;
}

/** One day's window at a time, so a day packed with junk rows can't hide the others. */
function daysOf(window: CrashQueryWindow): ReadonlyArray<CrashQueryWindow> {
  const start = Date.parse(window.startTime);
  const days = Math.round((Date.parse(window.endTime) - start) / DAY_MS);

  return Array.from({ length: days }, (_, i) => ({
    startTime: new Date(start + i * DAY_MS).toISOString(),
    endTime: new Date(start + (i + 1) * DAY_MS).toISOString(),
    endDay: window.endDay,
  }));
}

/** Per-version, per-day and per-breakdown rows for `signatures`, and which had rows cut. */
async function loadDetails(
  config: CrashSourceConfig,
  window: CrashQueryWindow,
  span: QuerySpan,
  signatures: ReadonlyArray<CrashSignature>
) {
  const { dataset, reportsDataset } = config;
  const crashSpan = { startTime: window.startTime, endTime: window.endTime };
  const truncated = new Set<CrashSignature>();

  const run = <A>(apl: string, range: QuerySpan, schema: Schema.Codec<A>, limit: number) =>
    queryApl(
      config,
      { apl, startTime: range.startTime, endTime: range.endTime, rowLimit: limit },
      schema
    );

  const versions = (batch: ReadonlyArray<CrashSignature>) =>
    run(
      rollingCrashVersionsApl(dataset, reportsDataset, window, batch),
      span,
      VersionRow,
      BREAKDOWN_LIMIT
    );

  const topVersions = (signature: CrashSignature) => {
    truncated.add(signature);

    return run(
      rollingCrashVersionsApl(dataset, reportsDataset, window, [signature], TRUNCATED_LIMIT),
      span,
      VersionRow,
      TRUNCATED_LIMIT + 1
    );
  };

  const registrations = (batch: ReadonlyArray<CrashSignature>) =>
    run(
      crashRegistrationsApl(dataset, reportsDataset, window, batch),
      span,
      RegistrationRow,
      BREAKDOWN_LIMIT
    );

  const topRegistrations = (signature: CrashSignature) =>
    run(
      crashRegistrationsApl(dataset, reportsDataset, window, [signature], TRUNCATED_LIMIT),
      span,
      RegistrationRow,
      TRUNCATED_LIMIT + 1
    );

  const daily = (batch: ReadonlyArray<CrashSignature>) =>
    run(
      rollingCrashDailyCountsApl(dataset, window, batch),
      crashSpan,
      DailyCountRow,
      BREAKDOWN_LIMIT
    );

  const breakdowns = (batch: ReadonlyArray<CrashSignature>) =>
    run(
      rollingCrashDailyBreakdownsApl(dataset, window, batch),
      crashSpan,
      DailyBreakdownRow,
      BREAKDOWN_LIMIT
    );

  const topBreakdowns = async (signature: CrashSignature) => {
    truncated.add(signature);

    const days = await Promise.all(
      daysOf(window).map((day) =>
        run(
          rollingCrashDailyBreakdownsApl(dataset, day, [signature], TRUNCATED_LIMIT),
          day,
          DailyBreakdownRow,
          TRUNCATED_LIMIT + 1
        )
      )
    );

    return days.flat();
  };

  const [versionRows, breakdownRows, registrationRows, dailyRows] = await Promise.all([
    queryInBatches(signatures, versions, topVersions),
    queryInBatches(signatures, breakdowns, topBreakdowns),
    queryInBatches(signatures, registrations, topRegistrations),
    // One row per signature and day, so a batch stays far below the cap.
    daily(signatures),
  ]);

  return { versionRows, breakdownRows, registrationRows, dailyRows, truncated };
}

const decodeRegistrationKey = Schema.decodeUnknownSync(RegistrationKey);

const registrationOf = ({ key, registered }: typeof RegistrationRow.Type) => {
  const [signature, channel, appVersion] = decodeRegistrationKey(key.split("|"));

  return { signature, channel, appVersion, day: registered };
};

/** Reads anonymous rolling-window Crash Signature aggregates from Axiom (never stack frames). */
export function createAxiomCrashSource(config: CrashSourceConfig): RollingCrashSource {
  const describe = async (
    totals: ReadonlyArray<SummaryRow>,
    window: CrashQueryWindow,
    span: QuerySpan
  ): Promise<ReadonlyArray<RollingCrashSummary>> => {
    const { versionRows, breakdownRows, registrationRows, dailyRows, truncated } =
      await loadDetails(
        config,
        window,
        span,
        totals.map((row) => CrashSignature.make(row.signature))
      );

    const versionsBySig = groupByKey(versionRows, (row) => CrashSignature.make(row.signature));

    const registrationsBySig = groupByKey(
      registrationRows.map(registrationOf),
      (row) => row.signature
    );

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
        establishedHosts: row.establishedHosts,
      }));

      const days = (dailyBySig.get(signature) ?? [])
        .map((dayRow) => ({
          day: dayRow.day,
          crashes: dayRow.crashes,
          affectedHosts: dayRow.affectedHosts,
          firstSeen: dayRow.firstSeen,
          lastSeen: dayRow.lastSeen,
          truncated: truncated.has(signature),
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
        establishedHosts: total.establishedHosts,
        registrations: (registrationsBySig.get(signature) ?? []).map(
          ({ appVersion, channel, day }) => ({ appVersion, channel, day })
        ),
        weight: total.weight,
        firstSeen: total.firstSeen,
        lastSeen: total.lastSeen,
        versions,
        days,
      };
    });
  };

  const summaries = async (request: CrashSummaryRequest) => {
    const window: CrashQueryWindow = rollingCrashWindow(request.endDay, request.windowDays);

    const lookbackStart = new Date(
      Date.parse(window.endTime) - ESTABLISHED_LOOKBACK_DAYS * DAY_MS
    ).toISOString();

    const span = { startTime: lookbackStart, endTime: window.endTime };
    const totals = await loadTotals(config, window, span, request);
    const found: Array<RollingCrashSummary> = [];

    for (const batch of chunk(totals, SIGNATURE_BATCH))
      found.push(...(await describe(batch, window, span)));

    return found;
  };

  return { summaries };
}
