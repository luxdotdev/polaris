/**
 * Fixed-bucket histograms for Product Telemetry (ADR 0142, ENG-1382).
 * Each histogram stores integer counts of exact length `bounds.length + 1`, where
 * index `i` counts samples `<= bounds[i]` (and `> bounds[i - 1]`) and the last slot
 * is the `+Infinity` overflow bucket.
 */
import { Schema } from "effect";
import type { TelemetryTier } from "./consent.ts";

export interface HistogramSpec {
  readonly bounds: ReadonlyArray<number>;
  readonly unit: string;
  readonly description: string;
  readonly tier: TelemetryTier;
  readonly maxSamplesPerHour: number;
}

export const HISTOGRAM_SPECS = {
  ttftMs: {
    bounds: [100, 250, 500, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000],
    unit: "ms",
    description: "Time to first token on Agent Session Turns.",
    tier: "usageMetrics",
    maxSamplesPerHour: 50_000,
  },
  tokensPerSec: {
    bounds: [5, 10, 20, 40, 60, 80, 100, 150, 200, 300, 500],
    unit: "tok/s",
    description: "Output tokens per second measured over active generation time.",
    tier: "usageMetrics",
    maxSamplesPerHour: 50_000,
  },
  turnDurationMs: {
    bounds: [1_000, 5_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000],
    unit: "ms",
    description: "Total wall-clock duration of completed Agent Session Turns.",
    tier: "usageMetrics",
    maxSamplesPerHour: 50_000,
  },
  workspaceSwitchMs: {
    bounds: [10, 25, 50, 75, 100, 150, 250, 500, 1_000],
    unit: "ms",
    description: "Client Workspace switch latency (budget: under 100 ms).",
    tier: "usageMetrics",
    maxSamplesPerHour: 10_000,
  },
  frameBudgetMs: {
    bounds: [4, 6, 8.3, 12, 16.7, 25, 33.3, 50, 100],
    unit: "ms",
    description:
      "Client render frame duration (180 Hz = 5.6 ms, 120 Hz = 8.3 ms, 60 Hz = 16.7 ms).",
    tier: "usageMetrics",
    maxSamplesPerHour: 1_000_000,
  },
  memoryMb: {
    bounds: [32, 64, 128, 256, 384, 512, 768, 1_024, 1_536, 2_048],
    unit: "MB",
    description: "Process resident memory (RSS) samples.",
    tier: "usageMetrics",
    maxSamplesPerHour: 100_000,
  },
  cpuPct: {
    bounds: [1, 5, 10, 25, 50, 75, 100, 200, 400],
    unit: "%",
    description: "Process CPU utilization samples across cores.",
    tier: "usageMetrics",
    maxSamplesPerHour: 100_000,
  },
  eventLoopLagMs: {
    bounds: [1, 5, 10, 25, 50, 100, 250, 500, 1_000],
    unit: "ms",
    description: "Daemon or Client event-loop lag samples.",
    tier: "usageMetrics",
    maxSamplesPerHour: 100_000,
  },
  startupMs: {
    bounds: [50, 100, 250, 500, 1_000, 2_000, 5_000, 10_000, 30_000],
    unit: "ms",
    description: "Cold-start duration of a Daemon or Client launch.",
    tier: "usageMetrics",
    maxSamplesPerHour: 10_000,
  },
  relayRttMs: {
    bounds: [10, 25, 50, 100, 200, 400, 800, 1_500, 3_000],
    unit: "ms",
    description: "Round-trip latency over the Polaris Relay.",
    tier: "usageMetrics",
    maxSamplesPerHour: 100_000,
  },
} as const satisfies Record<string, HistogramSpec>;

export type HistogramName = keyof typeof HISTOGRAM_SPECS;

export const HISTOGRAM_NAMES = [
  "ttftMs",
  "tokensPerSec",
  "turnDurationMs",
  "workspaceSwitchMs",
  "frameBudgetMs",
  "memoryMb",
  "cpuPct",
  "eventLoopLagMs",
  "startupMs",
  "relayRttMs",
] as const satisfies ReadonlyArray<HistogramName>;

const NonNegInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
);

/** Schema for a fixed-bucket histogram whose `counts` has exact length `bounds.length + 1`. */
export const fixedHistogramSchema = (spec: HistogramSpec) => {
  const bucketCount = spec.bounds.length + 1;

  return Schema.Struct({
    counts: Schema.Array(NonNegInt).check(
      Schema.isMinLength(bucketCount),
      Schema.isMaxLength(bucketCount)
    ),
  });
};

export const TtftHistogram = fixedHistogramSchema(HISTOGRAM_SPECS.ttftMs);

export const TokensPerSecHistogram = fixedHistogramSchema(HISTOGRAM_SPECS.tokensPerSec);

export const TurnDurationHistogram = fixedHistogramSchema(HISTOGRAM_SPECS.turnDurationMs);

export const WorkspaceSwitchHistogram = fixedHistogramSchema(HISTOGRAM_SPECS.workspaceSwitchMs);

export const FrameBudgetHistogram = fixedHistogramSchema(HISTOGRAM_SPECS.frameBudgetMs);

export const MemoryHistogram = fixedHistogramSchema(HISTOGRAM_SPECS.memoryMb);

export const CpuHistogram = fixedHistogramSchema(HISTOGRAM_SPECS.cpuPct);

export const EventLoopLagHistogram = fixedHistogramSchema(HISTOGRAM_SPECS.eventLoopLagMs);

export const StartupHistogram = fixedHistogramSchema(HISTOGRAM_SPECS.startupMs);

export const RelayRttHistogram = fixedHistogramSchema(HISTOGRAM_SPECS.relayRttMs);

export interface FixedHistogram {
  readonly counts: ReadonlyArray<number>;
}

/**
 * Bucket index for a non-negative sample `value`, or `null` for `NaN` / negative values.
 * `value <= bounds[i]` lands in bucket `i`; larger values (including `+Infinity`) land in `bounds.length`.
 */
export const bucketIndex = (bounds: ReadonlyArray<number>, value: number): number | null => {
  if (Number.isNaN(value) || value < 0) return null;

  for (let i = 0; i < bounds.length; i += 1) {
    const upper = bounds[i];

    if (upper !== undefined && value <= upper) return i;
  }

  return bounds.length;
};

export const emptyHistogram = (bounds: ReadonlyArray<number>): FixedHistogram => ({
  counts: Array.from({ length: bounds.length + 1 }, () => 0),
});

/** Purely returns a new histogram with `value` recorded; ignores `NaN` or negative values. */
export const recordHistogramSample = (
  histogram: FixedHistogram,
  bounds: ReadonlyArray<number>,
  value: number
): FixedHistogram => {
  const idx = bucketIndex(bounds, value);

  if (idx === null || idx >= histogram.counts.length) return histogram;
  const next = [...histogram.counts];

  next[idx] = (next[idx] ?? 0) + 1;

  return { counts: next };
};

/** Element-wise sum of two histograms with identical bucket counts. */
export const mergeHistograms = (a: FixedHistogram, b: FixedHistogram): FixedHistogram => {
  if (a.counts.length !== b.counts.length) {
    throw new Error(`Histogram length mismatch: ${a.counts.length} !== ${b.counts.length}`);
  }

  return {
    counts: a.counts.map((count, i) => count + (b.counts[i] ?? 0)),
  };
};

export const histogramSampleCount = (histogram: FixedHistogram): number =>
  histogram.counts.reduce((sum, count) => sum + count, 0);

/**
 * Linearly interpolated quantile (`0 <= q <= 1`) from fixed bucket counts.
 * Returns `null` when the histogram has zero samples.
 */
export const histogramQuantile = (
  histogram: FixedHistogram,
  bounds: ReadonlyArray<number>,
  q: number
): number | null => {
  const total = histogramSampleCount(histogram);

  if (total === 0) return null;
  const clampedQ = Math.min(1, Math.max(0, q));
  const rank = clampedQ * total;

  let cumulative = 0;

  for (let i = 0; i < histogram.counts.length; i += 1) {
    const count = histogram.counts[i] ?? 0;

    if (count === 0) continue;
    const next = cumulative + count;

    if (next >= rank) {
      const lower = i === 0 ? 0 : (bounds[i - 1] ?? 0);
      const upper = bounds[i];

      if (upper === undefined) return lower;
      const fraction = (rank - cumulative) / count;

      return lower + fraction * (upper - lower);
    }

    cumulative = next;
  }

  return bounds[bounds.length - 1] ?? 0;
};
