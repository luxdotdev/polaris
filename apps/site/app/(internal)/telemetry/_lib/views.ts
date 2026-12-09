/**
 * What each dashboard page shows, computed from the query sources: plain data the pages render and
 * the tests check against the seeded fixtures.
 */
import {
  ERROR_TAGS,
  FEATURE_KEYS,
  HISTOGRAM_SPECS,
  mergeHistograms,
  type ErrorTag,
  type FeatureKey,
  type HistogramName,
  type OnboardingMilestone,
} from "@polaris/telemetry";
import type {
  BudgetHistogramsRow,
  LatencyDimension,
  LatencyHistogramsRow,
  TelemetryQueryFilter,
} from "@polaris/telemetry/query";
import type { Sources } from "./sources";
import { histogramMean, isRegression, quantile, regressionPct } from "./stats";
import { REGRESSION_METRICS, type RegressionMetric } from "./regressions";

export interface Spread {
  readonly p50: number | null;
  readonly p95: number | null;
}

const spread = (name: HistogramName, counts: ReadonlyArray<number>): Spread => ({
  p50: quantile(name, counts, 0.5),
  p95: quantile(name, counts, 0.95),
});

const emptyCounts = (name: HistogramName): ReadonlyArray<number> =>
  Array.from({ length: HISTOGRAM_SPECS[name].bounds.length + 1 }, () => 0);

export interface LatencyRow {
  readonly bucket: string;
  readonly turns: number;
  readonly activeHosts: number;
  readonly ttftMs: Spread;
  readonly tokensPerSec: Spread;
  readonly turnDurationMs: Spread;
}

export async function latencyView(
  sources: Sources,
  filter: TelemetryQueryFilter,
  by: LatencyDimension
): Promise<ReadonlyArray<LatencyRow>> {
  const rows = await sources.internal.latencyBy(filter, by);

  return rows.map((row) => ({
    bucket: row.bucket,
    turns: row.turns,
    activeHosts: row.activeHosts,
    ttftMs: spread("ttftMs", row.ttftMs),
    tokensPerSec: spread("tokensPerSec", row.tokensPerSec),
    turnDurationMs: spread("turnDurationMs", row.turnDurationMs),
  }));
}

/** The Desktop App's budgets (AGENTS.md, Performance): p95 against each limit. */
export const DESKTOP_BUDGETS = {
  workspaceSwitchMs: { label: "Workspace switch", limit: 100, unit: "ms" },
  frameBudgetMs: { label: "Frame time", limit: 1000 / 120, unit: "ms" },
  memoryMb: { label: "Memory", limit: 1024, unit: "MB" },
} as const satisfies Partial<Record<HistogramName, { label: string; limit: number; unit: string }>>;

export type DesktopBudget = keyof typeof DESKTOP_BUDGETS;

export const BUDGET_KEYS = [
  "workspaceSwitchMs",
  "frameBudgetMs",
  "memoryMb",
] as const satisfies ReadonlyArray<DesktopBudget>;

export interface BudgetRow {
  readonly bucket: string;
  readonly reports: number;
  readonly activeHosts: number;
  readonly droppedFramesPerReport: number;
  readonly p95: Readonly<Record<DesktopBudget, number | null>>;
  readonly p50: Readonly<Record<DesktopBudget, number | null>>;
}

const budgetRow = (row: BudgetHistogramsRow): BudgetRow => {
  const at = (q: number): Record<DesktopBudget, number | null> => ({
    workspaceSwitchMs: quantile("workspaceSwitchMs", row.workspaceSwitchMs, q),
    frameBudgetMs: quantile("frameBudgetMs", row.frameBudgetMs, q),
    memoryMb: quantile("memoryMb", row.memoryMb, q),
  });

  return {
    bucket: row.bucket,
    reports: row.reports,
    activeHosts: row.activeHosts,
    droppedFramesPerReport: row.reports === 0 ? 0 : row.droppedFrames / row.reports,
    p50: at(0.5),
    p95: at(0.95),
  };
};

const mergeCounts = (a: ReadonlyArray<number>, b: ReadonlyArray<number>) =>
  mergeHistograms({ counts: a }, { counts: b }).counts;

const totalOf = (rows: ReadonlyArray<BudgetHistogramsRow>, hosts: number): BudgetHistogramsRow => {
  let total: BudgetHistogramsRow = {
    bucket: "All",
    reports: 0,
    activeHosts: hosts,
    droppedFrames: 0,
    longTasks: 0,
    workspaceSwitchMs: emptyCounts("workspaceSwitchMs"),
    frameBudgetMs: emptyCounts("frameBudgetMs"),
    memoryMb: emptyCounts("memoryMb"),
    cpuPct: emptyCounts("cpuPct"),
    startupMs: emptyCounts("startupMs"),
  };

  for (const row of rows) {
    total = {
      bucket: total.bucket,
      activeHosts: hosts,
      reports: total.reports + row.reports,
      droppedFrames: total.droppedFrames + row.droppedFrames,
      longTasks: total.longTasks + row.longTasks,
      workspaceSwitchMs: mergeCounts(total.workspaceSwitchMs, row.workspaceSwitchMs),
      frameBudgetMs: mergeCounts(total.frameBudgetMs, row.frameBudgetMs),
      memoryMb: mergeCounts(total.memoryMb, row.memoryMb),
      cpuPct: mergeCounts(total.cpuPct, row.cpuPct),
      startupMs: mergeCounts(total.startupMs, row.startupMs),
    };
  }

  return total;
};

export interface BudgetsView {
  readonly total: BudgetRow;
  readonly byDay: ReadonlyArray<BudgetRow>;
  readonly byClass: ReadonlyArray<BudgetRow>;
}

/** Client Reports only: the budgets are the Desktop App's, not the Daemon's. */
export async function budgetsView(
  sources: Sources,
  filter: TelemetryQueryFilter
): Promise<BudgetsView> {
  const client: TelemetryQueryFilter = { ...filter, processKind: "client" };

  const [byDay, byClass, hosts] = await Promise.all([
    sources.internal.budgetsBy(client, "day"),
    sources.internal.budgetsBy(client, "performanceClass"),
    sources.internal.reportingHostsBy(client, "channel"),
  ]);

  const activeHosts = hosts.reduce((sum, row) => sum + row.activeHosts, 0);

  return {
    total: budgetRow(totalOf(byClass, activeHosts)),
    byDay: byDay.map(budgetRow),
    byClass: byClass.map(budgetRow),
  };
}

export type ShareMeasure = "outputTokens" | "turns";

export interface ShareSeries {
  readonly model: string;
  readonly harness: string;
  readonly values: ReadonlyArray<number>;
  readonly total: number;
  readonly share: number;
}

export interface ShareView {
  readonly days: ReadonlyArray<string>;
  readonly series: ReadonlyArray<ShareSeries>;
  readonly total: number;
}

/** The top Models by the measure, each its own series; the rest fold into Other. */
export const SHARE_TOP_MODELS = 8;

export async function shareView(
  sources: Sources,
  filter: TelemetryQueryFilter,
  measure: ShareMeasure
): Promise<ShareView> {
  const rows = await sources.query.dailyModelShare(filter);
  const days = [...new Set(rows.map((row) => row.day))].sort();
  const dayIndex = new Map(days.map((day, i) => [day, i]));
  const byModel = new Map<string, { harness: string; values: Array<number> }>();

  for (const row of rows) {
    const entry = byModel.get(row.model) ?? { harness: row.harness, values: days.map(() => 0) };
    const i = dayIndex.get(row.day) ?? 0;

    entry.values[i] = (entry.values[i] ?? 0) + row[measure];
    byModel.set(row.model, entry);
  }

  const sum = (values: ReadonlyArray<number>) => values.reduce((a, b) => a + b, 0);
  const ranked = [...byModel.entries()].sort(([, a], [, b]) => sum(b.values) - sum(a.values));
  const top = ranked.slice(0, SHARE_TOP_MODELS);
  const rest = ranked.slice(SHARE_TOP_MODELS);
  const total = sum(ranked.map(([, entry]) => sum(entry.values)));

  const series = top.map(([model, entry]) => ({ model, ...entry }));

  if (rest.length > 0) {
    series.push({
      model: "Other",
      harness: "custom",
      values: days.map((_, i) => sum(rest.map(([, entry]) => entry.values[i] ?? 0))),
    });
  }

  return {
    days,
    total,
    series: series.map((entry) => ({
      ...entry,
      total: sum(entry.values),
      share: total === 0 ? 0 : sum(entry.values) / total,
    })),
  };
}

export interface AdoptionRow {
  readonly feature: FeatureKey;
  readonly activeHosts: number;
  readonly totalCount: number;
  readonly share: number;
}

export interface AdoptionView {
  readonly activeHosts: number;
  readonly rows: ReadonlyArray<AdoptionRow>;
}

/**
 * Every feature in the schema, unused ones at zero, against every installation (Client or Daemon)
 * that sent an hourly Report: features are counted by Installation ID, so the base must be too.
 */
export async function adoptionView(
  sources: Sources,
  filter: TelemetryQueryFilter
): Promise<AdoptionView> {
  const [rows, hosts] = await Promise.all([
    sources.query.featureAdoption(filter),
    sources.internal.reportingHostsBy(filter, "channel"),
  ]);

  const activeHosts = hosts.reduce((sum, row) => sum + row.activeHosts, 0);
  const byFeature = new Map(rows.map((row) => [row.feature, row]));

  return {
    activeHosts,
    rows: FEATURE_KEYS.map((feature) => {
      const row = byFeature.get(feature);
      const used = row?.activeHosts ?? 0;

      return {
        feature,
        activeHosts: used,
        totalCount: row?.totalCount ?? 0,
        share: activeHosts === 0 ? 0 : Math.min(1, used / activeHosts),
      };
    }).sort((a, b) => b.activeHosts - a.activeHosts || b.totalCount - a.totalCount),
  };
}

export interface FunnelStep {
  readonly milestone: OnboardingMilestone;
  readonly hosts: number;
  /** Of the step before; 1 for the first step. */
  readonly fromPrevious: number;
  /** Of installs. */
  readonly fromStart: number;
}

export async function funnelView(
  sources: Sources,
  filter: TelemetryQueryFilter
): Promise<ReadonlyArray<FunnelStep>> {
  const rows = await sources.query.onboardingFunnel(filter);
  const start = rows[0]?.hosts ?? 0;

  return rows.map((row, i) => {
    const previous = i === 0 ? row.hosts : (rows[i - 1]?.hosts ?? 0);

    return {
      milestone: row.milestone,
      hosts: row.hosts,
      fromPrevious: previous === 0 ? 0 : row.hosts / previous,
      fromStart: start === 0 ? 0 : row.hosts / start,
    };
  });
}

export const isCrashTag = (tag: ErrorTag): boolean => tag.startsWith("crash-");

export interface CrashTagRow {
  readonly tag: ErrorTag;
  readonly crash: boolean;
  readonly totalCount: number;
  readonly affectedHosts: number;
  /** Occurrences per 100 reporting Hosts on each channel. */
  readonly per100: Readonly<Record<string, number>>;
}

export interface CrashesView {
  readonly hostsByChannel: Readonly<Record<string, number>>;
  readonly tags: ReadonlyArray<CrashTagRow>;
  readonly daily: ReadonlyArray<{
    readonly day: string;
    readonly crashes: number;
    readonly errors: number;
  }>;
}

export async function crashesView(
  sources: Sources,
  filter: TelemetryQueryFilter
): Promise<CrashesView> {
  const [byChannel, byDay, hosts] = await Promise.all([
    sources.internal.errorsBy(filter, "channel"),
    sources.internal.errorsBy(filter, "day"),
    sources.internal.reportingHostsBy(filter, "channel"),
  ]);

  const hostsByChannel = Object.fromEntries(hosts.map((row) => [row.bucket, row.activeHosts]));

  const tags = ERROR_TAGS.flatMap((tag): ReadonlyArray<CrashTagRow> => {
    const rows = byChannel.filter((row) => row.tag === tag);

    if (rows.length === 0) return [];

    const per100 = Object.fromEntries(
      rows.map((row) => {
        const channelHosts = hostsByChannel[row.bucket] ?? 0;

        return [row.bucket, channelHosts === 0 ? 0 : (row.totalCount / channelHosts) * 100];
      })
    );

    return [
      {
        tag,
        crash: isCrashTag(tag),
        totalCount: rows.reduce((sum, row) => sum + row.totalCount, 0),
        affectedHosts: rows.reduce((sum, row) => sum + row.affectedHosts, 0),
        per100,
      },
    ];
  }).sort((a, b) => Number(b.crash) - Number(a.crash) || b.totalCount - a.totalCount);

  const days = [...new Set(byDay.map((row) => row.bucket))].sort();

  const daily = days.map((day) => {
    const rows = byDay.filter((row) => row.bucket === day);

    const count = (crash: boolean) =>
      rows.filter((row) => isCrashTag(row.tag) === crash).reduce((s, r) => s + r.totalCount, 0);

    return { day, crashes: count(true), errors: count(false) };
  });

  return { hostsByChannel, tags, daily };
}

export interface RegressionRow {
  readonly metric: RegressionMetric;
  readonly stable: number | null;
  readonly nightly: number | null;
  readonly stableP95: number | null;
  readonly nightlyP95: number | null;
  readonly pct: number | null;
  readonly regressed: boolean;
}

export interface RegressionsView {
  readonly rows: ReadonlyArray<RegressionRow>;
  readonly crashRate: {
    readonly stable: number | null;
    readonly nightly: number | null;
    readonly pct: number | null;
  };
}

const countsFor = (
  metric: RegressionMetric,
  latency: LatencyHistogramsRow | undefined,
  budgets: BudgetHistogramsRow | undefined
): ReadonlyArray<number> => {
  switch (metric.name) {
    case "ttftMs":
    case "tokensPerSec":
    case "turnDurationMs":
      return latency?.[metric.name] ?? emptyCounts(metric.name);
    case "workspaceSwitchMs":
    case "frameBudgetMs":
    case "memoryMb":
    case "cpuPct":
    case "startupMs":
      return budgets?.[metric.name] ?? emptyCounts(metric.name);
    default:
      return emptyCounts(metric.name);
  }
};

/** Nightly against Stable on each metric's mean, as the Axiom monitor compares them. */
export async function regressionsView(
  sources: Sources,
  filter: TelemetryQueryFilter
): Promise<RegressionsView> {
  const { channel: _ignored, ...bothChannels } = filter;

  const [latency, budgets, errors, hosts] = await Promise.all([
    sources.internal.latencyBy(bothChannels, "channel"),
    sources.internal.budgetsBy(bothChannels, "channel"),
    sources.internal.errorsBy(bothChannels, "channel"),
    sources.internal.reportingHostsBy(bothChannels, "channel"),
  ]);

  const latencyBy = new Map(latency.map((row) => [row.bucket, row]));
  const budgetsBy = new Map(budgets.map((row) => [row.bucket, row]));

  const rows = REGRESSION_METRICS.map((metric) => {
    const stableCounts = countsFor(metric, latencyBy.get("stable"), budgetsBy.get("stable"));
    const nightlyCounts = countsFor(metric, latencyBy.get("nightly"), budgetsBy.get("nightly"));
    const stable = histogramMean(metric.name, stableCounts);
    const nightly = histogramMean(metric.name, nightlyCounts);
    const pct = regressionPct(stable, nightly, metric.worse);

    return {
      metric,
      stable,
      nightly,
      stableP95: quantile(metric.name, stableCounts, 0.95),
      nightlyP95: quantile(metric.name, nightlyCounts, 0.95),
      pct,
      regressed: isRegression(pct),
    };
  });

  const rate = (channel: string): number | null => {
    const channelHosts = hosts.find((row) => row.bucket === channel)?.activeHosts ?? 0;

    const crashes = errors
      .filter((row) => row.bucket === channel && isCrashTag(row.tag))
      .reduce((sum, row) => sum + row.totalCount, 0);

    return channelHosts === 0 ? null : (crashes / channelHosts) * 100;
  };

  const stableRate = rate("stable");
  const nightlyRate = rate("nightly");

  return {
    rows,
    crashRate: {
      stable: stableRate,
      nightly: nightlyRate,
      pct: regressionPct(stableRate, nightlyRate, "higher"),
    },
  };
}
