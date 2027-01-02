/**
 * What each dashboard page shows, computed from the query sources: plain data the pages render and
 * the tests check against the seeded fixtures.
 */
import {
  CUSTOM_CATALOGUE_VALUE,
  SESSION_START_KINDS,
  FEATURE_KEYS,
  HISTOGRAM_SPECS,
  ONBOARDING_MILESTONES,
  mergeHistograms,
  type FeatureKey,
  type HistogramName,
  type OnboardingMilestone,
  type SessionStartKind,
} from "@polaris/telemetry";
import type {
  BudgetHistogramsRow,
  LatencyDimension,
  LatencyHistogramsRow,
  TelemetryQueryFilter,
} from "@polaris/telemetry/query";
import { fmtShare } from "../_components/format";
import type { Sources } from "./sources";
import { histogramMean, isRegression, quantile, regressionPct } from "./stats";
import { REGRESSION_METRICS, type RegressionMetric } from "./regressions";
import { crashRatesByChannel, readCrashData, type CrashData } from "./crashes";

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
  /** The share of Models Polaris doesn't know by name, whether or not they are in the top. */
  readonly customShare: number;
  readonly bySessionStart: ReadonlyArray<{
    readonly kind: SessionStartKind;
    readonly total: number;
  }>;
}

/** The top Models by the measure, each its own series; the rest fold into Other. */
export const SHARE_TOP_MODELS = 8;

/** Above this, the Model catalogue is probably missing a release (ADR 0172). */
export const CUSTOM_SHARE_LIMIT = 0.1;

/** What to say when too much of the measure is `custom`, or null. */
export const customShareWarning = ({ customShare }: ShareView, unit: string): string | null =>
  customShare > CUSTOM_SHARE_LIMIT
    ? `${fmtShare(customShare)} of ${unit} come from Models Polaris doesn't know by name. The Model catalogue may be missing a release.`
    : null;

export async function shareView(
  sources: Sources,
  filter: TelemetryQueryFilter,
  measure: ShareMeasure,
  sessionStart: SessionStartKind | null = null
): Promise<ShareView> {
  const allRows = await sources.query.dailyModelShare(filter);

  const rows =
    sessionStart === null ? allRows : allRows.filter((row) => row.sessionStart === sessionStart);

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
    customShare: total === 0 ? 0 : sum(byModel.get(CUSTOM_CATALOGUE_VALUE)?.values ?? []) / total,
    bySessionStart: SESSION_START_KINDS.map((kind) => ({
      kind,
      total: sum(allRows.filter((row) => row.sessionStart === kind).map((row) => row[measure])),
    })),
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
  /** Of the step before; 1 for the first step, null when it isn't a part of that step. */
  readonly fromPrevious: number | null;
  /** Of installs; null when it isn't a part of them. */
  readonly fromStart: number | null;
}

/** Installations that set up before they began reporting send only later steps, so a step can outgrow its base. */
const shareOf = (hosts: number, base: number): number | null =>
  base === 0 || hosts > base ? null : hosts / base;

/** Every step in onboarding order: the query's rows come unordered, without the steps nobody reached. */
export async function funnelView(
  sources: Sources,
  filter: TelemetryQueryFilter
): Promise<ReadonlyArray<FunnelStep>> {
  const rows = await sources.query.onboardingFunnel(filter);
  const reached = new Map(rows.map((row) => [row.milestone, row.hosts]));

  const steps = ONBOARDING_MILESTONES.map((milestone) => ({
    milestone,
    hosts: reached.get(milestone) ?? 0,
  }));

  const installs = steps[0]?.hosts ?? 0;

  return steps.map((step, i) => ({
    ...step,
    fromPrevious: shareOf(step.hosts, steps[i - 1]?.hosts ?? installs),
    fromStart: shareOf(step.hosts, installs),
  }));
}

export async function crashesView(sources: Sources, filter: TelemetryQueryFilter) {
  const [crashData, errors] = await Promise.all([
    readCrashData(sources, filter, true),
    sources.internal.errorsBy(filter, "channel"),
  ]);

  return { crashData, errors };
}

export type CrashesView = Awaited<ReturnType<typeof crashesView>>;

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
  readonly crashStatus: CrashData["status"];
  readonly crashRange: number;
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

  const [latency, budgets, crashes] = await Promise.all([
    sources.internal.latencyBy(bothChannels, "channel"),
    sources.internal.budgetsBy(bothChannels, "channel"),
    readCrashData(sources, bothChannels, false),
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

  const rates = crashRatesByChannel(crashes);
  const stableRate = rates.stable.rate;
  const nightlyRate = rates.nightly.rate;

  return {
    rows,
    crashStatus: crashes.status,
    crashRange: crashes.rangeDays,
    crashRate: {
      stable: stableRate,
      nightly: nightlyRate,
      pct:
        stableRate === null || stableRate === 0 || nightlyRate === null
          ? null
          : ((nightlyRate - stableRate) / stableRate) * 100,
    },
  };
}
