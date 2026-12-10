/**
 * The Nightly-vs-Stable regression metrics, defined once: the Regressions page compares them from
 * query rows, and `monitor.ts` turns the same list into the Axiom monitor's APL.
 */
import { HISTOGRAM_SPECS, type HistogramName } from "@polaris/telemetry";
import { aplColumn } from "@polaris/telemetry/query";
import { bucketMidpoints, REGRESSION_PERCENT_DECIMALS, type Worse } from "./stats";

export interface RegressionMetric {
  readonly name: HistogramName;
  readonly label: string;
  readonly unit: string;
  readonly worse: Worse;
  /** Where the histogram sits in a Report: one per usage entry, or one per Report. */
  readonly scope: "usage" | "report";
}

export const REGRESSION_METRICS: ReadonlyArray<RegressionMetric> = [
  { name: "ttftMs", label: "Time to first token", unit: "ms", worse: "higher", scope: "usage" },
  {
    name: "tokensPerSec",
    label: "Tokens per second",
    unit: "tok/s",
    worse: "lower",
    scope: "usage",
  },
  { name: "turnDurationMs", label: "Turn duration", unit: "ms", worse: "higher", scope: "usage" },
  {
    name: "workspaceSwitchMs",
    label: "Workspace switch",
    unit: "ms",
    worse: "higher",
    scope: "report",
  },
  { name: "frameBudgetMs", label: "Frame time", unit: "ms", worse: "higher", scope: "report" },
  { name: "memoryMb", label: "Memory", unit: "MB", worse: "higher", scope: "report" },
  { name: "cpuPct", label: "CPU", unit: "%", worse: "higher", scope: "report" },
  { name: "startupMs", label: "Startup", unit: "ms", worse: "higher", scope: "report" },
];

/** Fewer samples than this on either channel and a metric isn't compared: too noisy to alert. */
export const MIN_SAMPLES = 200;

const channelSum = (path: string, i: number, channel: string): string =>
  `sumif(tolong(${path}[${i}]), ${aplColumn("channel")} == "${channel}")`;

/** APL aggregations for one metric's sample count and midpoint-weighted sum on one channel. */
export const channelMeanTerms = (
  metric: RegressionMetric,
  channel: "stable" | "nightly"
): ReadonlyArray<string> => {
  const path =
    metric.scope === "usage" ? `usageEntry.${metric.name}.counts` : `${metric.name}Counts`;

  const mids = bucketMidpoints(metric.name);
  const buckets = HISTOGRAM_SPECS[metric.name].bounds.length + 1;
  const indexes = Array.from({ length: buckets }, (_, i) => i);
  const prefix = `${metric.name}_${channel}`;

  return [
    `${prefix}_n = ${indexes.map((i) => channelSum(path, i, channel)).join(" + ")}`,
    `${prefix}_w = ${indexes.map((i) => `${channelSum(path, i, channel)} * ${mids[i] ?? 0}`).join(" + ")}`,
  ];
};

/** `<name>_pct`: how much worse Nightly's mean is than Stable's, null below `MIN_SAMPLES`. */
export const regressionPctExpression = (metric: RegressionMetric): string => {
  const s = `${metric.name}_stable`;
  const n = `${metric.name}_nightly`;
  const stableMean = `(todouble(${s}_w) / ${s}_n)`;
  const nightlyMean = `(todouble(${n}_w) / ${n}_n)`;

  const difference =
    metric.worse === "higher" ? `${nightlyMean} - ${stableMean}` : `${stableMean} - ${nightlyMean}`;

  return `${metric.name}_pct = iff(${s}_n >= ${MIN_SAMPLES} and ${n}_n >= ${MIN_SAMPLES} and ${s}_w > 0, round((${difference}) * 100.0 / ${stableMean}, ${REGRESSION_PERCENT_DECIMALS}), real(null))`;
};
