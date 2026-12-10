/** Quantiles and means from fixed-bucket counts, and the Nightly-vs-Stable comparison. */
import { HISTOGRAM_SPECS, histogramQuantile, type HistogramName } from "@polaris/telemetry";

export const quantile = (
  name: HistogramName,
  counts: ReadonlyArray<number>,
  q: number
): number | null => histogramQuantile({ counts }, HISTOGRAM_SPECS[name].bounds, q);

/** Each bucket's midpoint; the overflow bucket counts at its lower bound. */
export const bucketMidpoints = (name: HistogramName): ReadonlyArray<number> => {
  const bounds = HISTOGRAM_SPECS[name].bounds;

  return [...bounds, Number.NaN].map((upper, i) => {
    const lower = i === 0 ? 0 : (bounds[i - 1] ?? 0);

    return Number.isNaN(upper) ? lower : (lower + upper) / 2;
  });
};

/** The histogram mean by bucket midpoints: the statistic the Axiom monitor computes in APL too. */
export const histogramMean = (
  name: HistogramName,
  counts: ReadonlyArray<number>
): number | null => {
  const mids = bucketMidpoints(name);
  let total = 0;
  let weighted = 0;

  counts.forEach((count, i) => {
    total += count;
    weighted += count * (mids[i] ?? 0);
  });

  return total === 0 ? null : weighted / total;
};

/** Which way is worse: higher latency, or lower throughput. */
export type Worse = "higher" | "lower";

/** The regression threshold: Nightly more than 10% worse than Stable. */
export const REGRESSION_THRESHOLD_PCT = 10;

/** Ignore floating-point noise when a mean falls exactly on the threshold. */
export const REGRESSION_PERCENT_DECIMALS = 9;

/** How much worse Nightly is than Stable, in percent (negative is better); null without both. */
export const regressionPct = (
  stable: number | null,
  nightly: number | null,
  worse: Worse
): number | null => {
  if (stable === null || nightly === null || stable <= 0 || nightly < 0) return null;

  const difference = worse === "higher" ? nightly - stable : stable - nightly;
  const pct = (difference * 100) / stable;

  return Number(pct.toFixed(REGRESSION_PERCENT_DECIMALS));
};

export const isRegression = (pct: number | null): boolean =>
  pct !== null && pct > REGRESSION_THRESHOLD_PCT;
