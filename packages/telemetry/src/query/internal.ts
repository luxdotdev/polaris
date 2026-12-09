/**
 * Internal dashboard queries (W1, ENG-1389): merged histograms and error counts grouped by one
 * dimension, so the site computes quantiles and Nightly-vs-Stable deltas from the same rows.
 */
import { Schema } from "effect";
import {
  emptyHistogram,
  HISTOGRAM_SPECS,
  mergeHistograms,
  type FixedHistogram,
  type HistogramName,
} from "../histograms.ts";
import {
  isHourlyReport,
  ErrorTag,
  type HourlyTelemetryReport,
  type TelemetryReport,
} from "../schema.ts";
import { inWindow, resolveBounds } from "./fixtureSource.ts";
import type { TelemetryQueryFilter } from "./types.ts";

export const LATENCY_DIMENSIONS = ["model", "harness", "performanceClass", "channel"] as const;

export const LatencyDimension = Schema.Literals(LATENCY_DIMENSIONS);

export type LatencyDimension = typeof LatencyDimension.Type;

export const BREAKDOWN_DIMENSIONS = ["day", "channel", "performanceClass", "appVersion"] as const;

export const BreakdownDimension = Schema.Literals(BREAKDOWN_DIMENSIONS);

export type BreakdownDimension = typeof BreakdownDimension.Type;

const Counts = Schema.Array(Schema.Number);

export const LatencyHistogramsRow = Schema.Struct({
  bucket: Schema.String,
  turns: Schema.Number,
  activeHosts: Schema.Number,
  ttftMs: Counts,
  tokensPerSec: Counts,
  turnDurationMs: Counts,
});

export type LatencyHistogramsRow = typeof LatencyHistogramsRow.Type;

export const BUDGET_HISTOGRAMS = [
  "workspaceSwitchMs",
  "frameBudgetMs",
  "memoryMb",
  "cpuPct",
  "startupMs",
] as const satisfies ReadonlyArray<HistogramName>;

export type BudgetHistogram = (typeof BUDGET_HISTOGRAMS)[number];

export const BudgetHistogramsRow = Schema.Struct({
  bucket: Schema.String,
  reports: Schema.Number,
  activeHosts: Schema.Number,
  droppedFrames: Schema.Number,
  longTasks: Schema.Number,
  workspaceSwitchMs: Counts,
  frameBudgetMs: Counts,
  memoryMb: Counts,
  cpuPct: Counts,
  startupMs: Counts,
});

export type BudgetHistogramsRow = typeof BudgetHistogramsRow.Type;

export const ErrorBreakdownRow = Schema.Struct({
  bucket: Schema.String,
  tag: ErrorTag,
  totalCount: Schema.Number,
  affectedHosts: Schema.Number,
});

export type ErrorBreakdownRow = typeof ErrorBreakdownRow.Type;

export const ReportingHostsRow = Schema.Struct({
  bucket: Schema.String,
  activeHosts: Schema.Number,
});

export type ReportingHostsRow = typeof ReportingHostsRow.Type;

/** Queries only the internal dashboards use; the public `/stats` stays on `TelemetryQuerySource`. */
export interface InternalTelemetryQuerySource {
  readonly latencyBy: (
    filter: TelemetryQueryFilter,
    dimension: LatencyDimension
  ) => Promise<ReadonlyArray<LatencyHistogramsRow>>;
  readonly budgetsBy: (
    filter: TelemetryQueryFilter,
    dimension: BreakdownDimension
  ) => Promise<ReadonlyArray<BudgetHistogramsRow>>;
  readonly errorsBy: (
    filter: TelemetryQueryFilter,
    dimension: BreakdownDimension
  ) => Promise<ReadonlyArray<ErrorBreakdownRow>>;
  /** Hosts that sent any hourly Report per bucket: the denominator for error rates. */
  readonly reportingHostsBy: (
    filter: TelemetryQueryFilter,
    dimension: BreakdownDimension
  ) => Promise<ReadonlyArray<ReportingHostsRow>>;
}

const breakdownKey = (report: TelemetryReport, dimension: BreakdownDimension): string => {
  switch (dimension) {
    case "day":
      return report.hour.slice(0, 10);
    case "channel":
      return report.channel;
    case "performanceClass":
      return report.environment.performanceClass;
    case "appVersion":
      return report.appVersion;
  }
};

const latencyKey = (
  report: HourlyTelemetryReport,
  entry: HourlyTelemetryReport["usage"][number],
  dimension: LatencyDimension
): string => {
  switch (dimension) {
    case "model":
      return entry.model;
    case "harness":
      return entry.harness;
    case "performanceClass":
      return report.environment.performanceClass;
    case "channel":
      return report.channel;
  }
};

const empty = (name: HistogramName): FixedHistogram => emptyHistogram(HISTOGRAM_SPECS[name].bounds);

const merge = (into: FixedHistogram, from: FixedHistogram | undefined): FixedHistogram =>
  from === undefined ? into : mergeHistograms(into, from);

const getOrCreate = <V>(map: Map<string, V>, key: string, create: () => V): V => {
  const existing = map.get(key);

  if (existing !== undefined) return existing;
  const created = create();

  map.set(key, created);

  return created;
};

interface LatencyAcc {
  turns: number;
  ttftMs: FixedHistogram;
  tokensPerSec: FixedHistogram;
  turnDurationMs: FixedHistogram;
  readonly hosts: Set<string>;
}

const hourlyIn = (
  reports: ReadonlyArray<TelemetryReport>,
  filter: TelemetryQueryFilter
): ReadonlyArray<HourlyTelemetryReport> => {
  const bounds = resolveBounds(reports, filter);

  return inWindow(reports, filter, bounds.startMs, bounds.endMs).filter(isHourlyReport);
};

const computeLatency = (
  reports: ReadonlyArray<HourlyTelemetryReport>,
  filter: TelemetryQueryFilter,
  dimension: LatencyDimension
): ReadonlyArray<LatencyHistogramsRow> => {
  const acc = new Map<string, LatencyAcc>();

  for (const report of reports) {
    for (const entry of report.usage) {
      if (filter.sessionStart !== undefined && entry.sessionStart !== filter.sessionStart) continue;

      const row = getOrCreate(acc, latencyKey(report, entry, dimension), () => ({
        turns: 0,
        ttftMs: empty("ttftMs"),
        tokensPerSec: empty("tokensPerSec"),
        turnDurationMs: empty("turnDurationMs"),
        hosts: new Set<string>(),
      }));

      row.turns += entry.turns;
      row.ttftMs = merge(row.ttftMs, entry.ttftMs);
      row.tokensPerSec = merge(row.tokensPerSec, entry.tokensPerSec);
      row.turnDurationMs = merge(row.turnDurationMs, entry.turnDurationMs);
      row.hosts.add(report.installationId);
    }
  }

  const minHosts = filter.minHosts ?? 1;

  return [...acc.entries()]
    .flatMap(([bucket, row]) =>
      row.hosts.size < minHosts
        ? []
        : [
            {
              bucket,
              turns: row.turns,
              activeHosts: row.hosts.size,
              ttftMs: row.ttftMs.counts,
              tokensPerSec: row.tokensPerSec.counts,
              turnDurationMs: row.turnDurationMs.counts,
            },
          ]
    )
    .sort((a, b) => b.turns - a.turns);
};

type BudgetAcc = Record<BudgetHistogram, FixedHistogram> & {
  reports: number;
  droppedFrames: number;
  longTasks: number;
  readonly hosts: Set<string>;
};

const newBudgetAcc = (): BudgetAcc => ({
  reports: 0,
  droppedFrames: 0,
  longTasks: 0,
  hosts: new Set<string>(),
  workspaceSwitchMs: empty("workspaceSwitchMs"),
  frameBudgetMs: empty("frameBudgetMs"),
  memoryMb: empty("memoryMb"),
  cpuPct: empty("cpuPct"),
  startupMs: empty("startupMs"),
});

const computeBudgets = (
  reports: ReadonlyArray<HourlyTelemetryReport>,
  dimension: BreakdownDimension
): ReadonlyArray<BudgetHistogramsRow> => {
  const acc = new Map<string, BudgetAcc>();

  for (const report of reports) {
    const row = getOrCreate(acc, breakdownKey(report, dimension), newBudgetAcc);

    row.reports += 1;
    row.droppedFrames += report.droppedFrames ?? 0;
    row.longTasks += report.longTasks ?? 0;
    row.hosts.add(report.installationId);

    for (const name of BUDGET_HISTOGRAMS) row[name] = merge(row[name], report.histograms[name]);
  }

  return [...acc.entries()]
    .map(([bucket, row]) => ({
      bucket,
      reports: row.reports,
      activeHosts: row.hosts.size,
      droppedFrames: row.droppedFrames,
      longTasks: row.longTasks,
      workspaceSwitchMs: row.workspaceSwitchMs.counts,
      frameBudgetMs: row.frameBudgetMs.counts,
      memoryMb: row.memoryMb.counts,
      cpuPct: row.cpuPct.counts,
      startupMs: row.startupMs.counts,
    }))
    .sort((a, b) => a.bucket.localeCompare(b.bucket));
};

const computeErrors = (
  reports: ReadonlyArray<HourlyTelemetryReport>,
  dimension: BreakdownDimension
): ReadonlyArray<ErrorBreakdownRow> => {
  const acc = new Map<string, { total: number; hosts: Set<string> }>();

  for (const report of reports) {
    const bucket = breakdownKey(report, dimension);

    for (const error of report.errors) {
      const row = getOrCreate(acc, `${bucket}|${error.tag}`, () => ({
        total: 0,
        hosts: new Set<string>(),
      }));

      row.total += error.count;
      row.hosts.add(report.installationId);
    }
  }

  return [...acc.entries()]
    .map(([key, row]) => {
      const split = key.lastIndexOf("|");

      return {
        bucket: key.slice(0, split),
        tag: Schema.decodeUnknownSync(ErrorTag)(key.slice(split + 1)),
        totalCount: row.total,
        affectedHosts: row.hosts.size,
      };
    })
    .sort((a, b) => a.bucket.localeCompare(b.bucket) || b.totalCount - a.totalCount);
};

const computeReportingHosts = (
  reports: ReadonlyArray<HourlyTelemetryReport>,
  dimension: BreakdownDimension
): ReadonlyArray<ReportingHostsRow> => {
  const acc = new Map<string, Set<string>>();

  for (const report of reports) {
    getOrCreate(acc, breakdownKey(report, dimension), () => new Set<string>()).add(
      report.installationId
    );
  }

  return [...acc.entries()]
    .map(([bucket, hosts]) => ({ bucket, activeHosts: hosts.size }))
    .sort((a, b) => a.bucket.localeCompare(b.bucket));
};

/** The internal queries over in-memory Reports (dev, tests and seeded previews). */
export const createFixtureInternalQuerySource = (
  reports: ReadonlyArray<TelemetryReport>
): InternalTelemetryQuerySource => ({
  latencyBy: async (filter, dimension) =>
    computeLatency(hourlyIn(reports, filter), filter, dimension),
  budgetsBy: async (filter, dimension) => computeBudgets(hourlyIn(reports, filter), dimension),
  errorsBy: async (filter, dimension) => computeErrors(hourlyIn(reports, filter), dimension),
  reportingHostsBy: async (filter, dimension) =>
    computeReportingHosts(hourlyIn(reports, filter), dimension),
});
