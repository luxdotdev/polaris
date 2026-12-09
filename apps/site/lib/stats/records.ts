/** Per-Host records for the fixture source; production reads aggregates (ENG-1390). */
import {
  type AgentUsageEntry,
  emptyHistogram,
  type FixedHistogram,
  HISTOGRAM_SPECS,
  isHourlyReport,
  mergeHistograms,
  type SessionStartKind,
  type TelemetryReport,
} from "@polaris/telemetry";
import type { PriceTable } from "@polaris/client/usage";
import type { StatsOptions, StatsOrigin, StatsSnapshot } from "./types";

export interface HostDay {
  readonly day: string;
  readonly host: string;
  /** Set by the public snapshot for a Host that does not yet count on this day. */
  readonly ineligible?: true;
}

/** One Host's usage on one UTC day for one Model id, Harness and starter. */
export interface HostDayUsage extends HostDay {
  /** The Model id as the Report carried it (effort and `-fast` kept, for pricing). */
  readonly model: string;
  readonly harness: string;
  readonly sessionStart: SessionStartKind;
  readonly turns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly tokensPerSec: FixedHistogram;
  readonly ttftMs: FixedHistogram;
}

/** One Host's environment on a day it sent any Report. */
export interface HostDayEnvironment extends HostDay {
  readonly os: string;
  readonly performanceClass: string;
}

export interface StatsRecords {
  readonly usage: ReadonlyArray<HostDayUsage>;
  readonly environment: ReadonlyArray<HostDayEnvironment>;
  readonly eligibleFrom?: ReadonlyMap<string, string>;
}

/** Inclusive first and last UTC day, `YYYY-MM-DD`. */
export interface DayWindow {
  readonly first: string;
  readonly last: string;
}

/** Records from Reports held in memory by fixtures and tests. */
export interface StatsRecordSource {
  /** The last complete UTC day with data. */
  readonly latestDay: () => Promise<string>;
  readonly records: (window: DayWindow) => Promise<StatsRecords>;
}

export interface StatsSnapshotSource {
  readonly snapshot: (
    table: PriceTable,
    options: StatsOptions,
    now: Date
  ) => Promise<StatsSnapshot>;
}

export type StatsSource = StatsRecordSource | StatsSnapshotSource;

type MutableUsage = { -readonly [K in keyof HostDayUsage]: HostDayUsage[K] };

const inWindow = (day: string, window: DayWindow) => day >= window.first && day <= window.last;

const addUsage = (
  acc: Map<string, MutableUsage>,
  day: string,
  host: string,
  entry: AgentUsageEntry
) => {
  const key = `${day}|${host}|${entry.model}|${entry.harness}|${entry.sessionStart}`;

  const row = acc.get(key) ?? {
    day,
    host,
    model: entry.model,
    harness: entry.harness,
    sessionStart: entry.sessionStart,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    tokensPerSec: emptyHistogram(HISTOGRAM_SPECS.tokensPerSec.bounds),
    ttftMs: emptyHistogram(HISTOGRAM_SPECS.ttftMs.bounds),
  };

  row.turns += entry.turns;
  row.inputTokens += entry.inputTokens;
  row.outputTokens += entry.outputTokens;
  row.cacheReadTokens += entry.cacheReadTokens;
  row.cacheWriteTokens += entry.cacheWriteTokens;

  if (entry.tokensPerSec !== undefined) {
    row.tokensPerSec = mergeHistograms(row.tokensPerSec, entry.tokensPerSec);
  }

  if (entry.ttftMs !== undefined) row.ttftMs = mergeHistograms(row.ttftMs, entry.ttftMs);
  acc.set(key, row);
};

/** Whether a Report's origin counts under `origin`. */
export const countsOrigin = (origin: StatsOrigin, report: TelemetryReport): boolean =>
  origin === "both" || report.origin === origin;

/**
 * Folds Daemon Reports into records. A Host is its Daemon's Installation ID; Client Reports and
 * Reports of another origin (by default every `origin: "seed"` one) are left out.
 */
export const recordsFromReports = (
  reports: ReadonlyArray<TelemetryReport>,
  window: DayWindow,
  origin: StatsOrigin = "live"
): StatsRecords => {
  const usage = new Map<string, MutableUsage>();
  const environment = new Map<string, HostDayEnvironment>();

  for (const report of reports) {
    if (!countsOrigin(origin, report) || report.processKind !== "daemon") continue;
    const day = report.hour.slice(0, 10);

    if (!inWindow(day, window)) continue;
    const host = report.installationId;

    environment.set(`${day}|${host}`, {
      day,
      host,
      os: report.environment.os,
      performanceClass: report.environment.performanceClass,
    });

    if (!isHourlyReport(report)) continue;

    for (const entry of report.usage) addUsage(usage, day, host, entry);
  }

  return { usage: [...usage.values()], environment: [...environment.values()] };
};

/** The last day any Report of `origin` covers. */
export const latestReportDay = (
  reports: ReadonlyArray<TelemetryReport>,
  origin: StatsOrigin = "live"
): string => {
  let latest = "";

  for (const report of reports) {
    if (!countsOrigin(origin, report)) continue;
    const day = report.hour.slice(0, 10);

    if (day > latest) latest = day;
  }

  return latest;
};

/** A source over Reports held in memory (fixtures, tests). */
export const reportRecordSource = (
  reports: ReadonlyArray<TelemetryReport>,
  origin: StatsOrigin = "live"
): StatsRecordSource => ({
  latestDay: async () => latestReportDay(reports, origin),
  records: async (window) => {
    const records = recordsFromReports(reports, window, origin);

    // Synthetic fixtures depict an already eligible cohort.
    const eligibleFrom = new Map(records.environment.map(({ host }) => [host, window.first]));

    return { ...records, eligibleFrom };
  },
});

const DAY_MS = 86_400_000;

/** The day `offset` days after `day` (negative goes back). */
export const shiftDay = (day: string, offset: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + offset * DAY_MS).toISOString().slice(0, 10);

/** Every day of a window in order. */
export const daysOf = (window: DayWindow): ReadonlyArray<string> => {
  const out: Array<string> = [];

  for (let day = window.first; day <= window.last; day = shiftDay(day, 1)) out.push(day);

  return out;
};
