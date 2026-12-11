/**
 * Pure plausibility bounds for incoming Telemetry Reports (ADR 0142, ENG-1382).
 * Called by the ingest route after strict schema validation to reject physically
 * implausible volumes, out-of-window timestamps, and duplicate dimension rows.
 */
import { HISTOGRAM_NAMES, HISTOGRAM_SPECS, histogramSampleCount } from "./histograms.ts";
import {
  isHeartbeatReport,
  type AgentUsageEntry,
  type HourlyTelemetryReport,
  type TelemetryReport,
} from "./schema.ts";

const HOUR_MS = 60 * 60 * 1000;

const DAY_MS = 24 * HOUR_MS;

export const PLAUSIBILITY_BOUNDS = {
  maxFutureSkewMs: 2 * HOUR_MS,
  maxLiveAgeMs: 8 * DAY_MS,
  maxSeedAgeMs: 365 * DAY_MS,
  maxTurnsPerHour: 5_000,
  maxInputTokensPerHour: 500_000_000,
  maxOutputTokensPerHour: 50_000_000,
  maxCacheReadTokensPerHour: 2_000_000_000,
  maxCacheWriteTokensPerHour: 500_000_000,
  maxGenerationMsPerHour: 64 * HOUR_MS,
  maxFeatureCountPerHour: 100_000,
  maxErrorCountPerHour: 100_000,
  maxIdleWakeupsPerHour: 100_000,
  maxDroppedFramesPerHour: 1_000_000,
  maxLongTasksPerHour: 100_000,
  maxStoreSizeMb: 1_000_000,
} as const;

export type PlausibilityViolationCode =
  | "hour-in-future"
  | "hour-too-old"
  | "duplicate-key"
  | "tokens-without-turns"
  | "turns-exceeded"
  | "tokens-exceeded"
  | "generation-time-exceeded"
  | "histogram-samples-exceeded"
  | "counter-exceeded";

export interface PlausibilityViolation {
  readonly code: PlausibilityViolationCode;
  readonly field: string;
  readonly message: string;
}

export type PlausibilityResult =
  | { readonly ok: true; readonly violations: readonly [] }
  | { readonly ok: false; readonly violations: ReadonlyArray<PlausibilityViolation> };

export interface PlausibilityOptions {
  /** Reference epoch milliseconds (defaults to `Date.now()`). */
  readonly now?: number;
}

const checkTimeWindow = (
  report: TelemetryReport,
  nowMs: number,
  violations: Array<PlausibilityViolation>
) => {
  const hourMs = Date.parse(report.hour);

  if (hourMs > nowMs + PLAUSIBILITY_BOUNDS.maxFutureSkewMs) {
    violations.push({
      code: "hour-in-future",
      field: "hour",
      message: `Report hour ${report.hour} is more than 2 hours in the future.`,
    });
  }

  const maxAge =
    report.origin === "seed" ? PLAUSIBILITY_BOUNDS.maxSeedAgeMs : PLAUSIBILITY_BOUNDS.maxLiveAgeMs;

  if (hourMs < nowMs - maxAge) {
    violations.push({
      code: "hour-too-old",
      field: "hour",
      message: `Report hour ${report.hour} is older than the ${report.origin} retention window.`,
    });
  }
};

const checkUniqueHarnesses = (
  report: TelemetryReport,
  violations: Array<PlausibilityViolation>
) => {
  const seen = new Set<string>();

  for (const entry of report.environment.harnesses) {
    if (seen.has(entry.harness)) {
      violations.push({
        code: "duplicate-key",
        field: "environment.harnesses",
        message: `Duplicate harness entry "${entry.harness}".`,
      });
    } else {
      seen.add(entry.harness);
    }
  }
};

const checkUsageEntries = (
  usage: ReadonlyArray<AgentUsageEntry>,
  violations: Array<PlausibilityViolation>
) => {
  const seenKeys = new Set<string>();
  let totalTurns = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalGenMs = 0;

  for (const entry of usage) {
    const key = `${entry.harness}:${entry.model}:${entry.sessionStart}`;

    if (seenKeys.has(key)) {
      violations.push({
        code: "duplicate-key",
        field: "usage",
        message: `Duplicate usage row for ${key}.`,
      });
    } else {
      seenKeys.add(key);
    }

    const rowTokens =
      entry.inputTokens + entry.outputTokens + entry.cacheReadTokens + entry.cacheWriteTokens;

    if (entry.turns === 0 && rowTokens > 0) {
      violations.push({
        code: "tokens-without-turns",
        field: "usage",
        message: `Usage row ${key} reports tokens with 0 turns.`,
      });
    }

    totalTurns += entry.turns;
    totalInput += entry.inputTokens;
    totalOutput += entry.outputTokens;
    totalCacheRead += entry.cacheReadTokens;
    totalCacheWrite += entry.cacheWriteTokens;
    totalGenMs += entry.generationMs;
  }

  if (totalTurns > PLAUSIBILITY_BOUNDS.maxTurnsPerHour) {
    violations.push({
      code: "turns-exceeded",
      field: "usage",
      message: `Total turns (${totalTurns}) exceed ${PLAUSIBILITY_BOUNDS.maxTurnsPerHour}/hour.`,
    });
  }

  checkTokenTotals(
    { totalInput, totalOutput, totalCacheRead, totalCacheWrite, totalGenMs },
    violations
  );
};

interface TokenTotals {
  readonly totalInput: number;
  readonly totalOutput: number;
  readonly totalCacheRead: number;
  readonly totalCacheWrite: number;
  readonly totalGenMs: number;
}

const checkTokenTotals = (totals: TokenTotals, violations: Array<PlausibilityViolation>) => {
  if (totals.totalInput > PLAUSIBILITY_BOUNDS.maxInputTokensPerHour) {
    violations.push({
      code: "tokens-exceeded",
      field: "usage.inputTokens",
      message: `Input tokens (${totals.totalInput}) exceed hourly bound.`,
    });
  }

  if (totals.totalOutput > PLAUSIBILITY_BOUNDS.maxOutputTokensPerHour) {
    violations.push({
      code: "tokens-exceeded",
      field: "usage.outputTokens",
      message: `Output tokens (${totals.totalOutput}) exceed hourly bound.`,
    });
  }

  if (totals.totalCacheRead > PLAUSIBILITY_BOUNDS.maxCacheReadTokensPerHour) {
    violations.push({
      code: "tokens-exceeded",
      field: "usage.cacheReadTokens",
      message: `Cache-read tokens (${totals.totalCacheRead}) exceed hourly bound.`,
    });
  }

  if (totals.totalCacheWrite > PLAUSIBILITY_BOUNDS.maxCacheWriteTokensPerHour) {
    violations.push({
      code: "tokens-exceeded",
      field: "usage.cacheWriteTokens",
      message: `Cache-write tokens (${totals.totalCacheWrite}) exceed hourly bound.`,
    });
  }

  if (totals.totalGenMs > PLAUSIBILITY_BOUNDS.maxGenerationMsPerHour) {
    violations.push({
      code: "generation-time-exceeded",
      field: "usage.generationMs",
      message: `Generation time (${totals.totalGenMs} ms) exceeds hourly bound.`,
    });
  }
};

const checkHourlyHistograms = (
  report: HourlyTelemetryReport,
  violations: Array<PlausibilityViolation>
) => {
  for (const name of HISTOGRAM_NAMES) {
    const histogram = report.histograms[name];

    if (histogram === undefined) continue;
    const samples = histogramSampleCount(histogram);
    const limit = HISTOGRAM_SPECS[name].maxSamplesPerHour;

    if (samples > limit) {
      violations.push({
        code: "histogram-samples-exceeded",
        field: `histograms.${name}`,
        message: `Histogram ${name} has ${samples} samples (max ${limit}/hour).`,
      });
    }
  }
};

const checkFeatureCounters = (
  report: HourlyTelemetryReport,
  violations: Array<PlausibilityViolation>
) => {
  const seen = new Set<string>();

  for (const row of report.features) {
    if (seen.has(row.feature)) {
      violations.push({
        code: "duplicate-key",
        field: "features",
        message: `Duplicate feature "${row.feature}".`,
      });
    } else seen.add(row.feature);

    if (row.count > PLAUSIBILITY_BOUNDS.maxFeatureCountPerHour) {
      violations.push({
        code: "counter-exceeded",
        field: `features.${row.feature}`,
        message: `Feature count (${row.count}) exceeds hourly bound.`,
      });
    }
  }
};

const checkErrorCounters = (
  report: HourlyTelemetryReport,
  violations: Array<PlausibilityViolation>
) => {
  const seen = new Set<string>();

  for (const row of report.errors) {
    if (seen.has(row.tag)) {
      violations.push({
        code: "duplicate-key",
        field: "errors",
        message: `Duplicate error tag "${row.tag}".`,
      });
    } else seen.add(row.tag);

    if (row.count > PLAUSIBILITY_BOUNDS.maxErrorCountPerHour) {
      violations.push({
        code: "counter-exceeded",
        field: `errors.${row.tag}`,
        message: `Error count (${row.count}) exceeds hourly bound.`,
      });
    }
  }
};

const checkOnboardingMilestones = (
  report: HourlyTelemetryReport,
  violations: Array<PlausibilityViolation>
) => {
  const seen = new Set<string>();

  for (const milestone of report.onboarding) {
    if (seen.has(milestone)) {
      violations.push({
        code: "duplicate-key",
        field: "onboarding",
        message: `Duplicate onboarding milestone "${milestone}".`,
      });
    } else seen.add(milestone);
  }
};

const checkHourlyCounters = (
  report: HourlyTelemetryReport,
  violations: Array<PlausibilityViolation>
) => {
  checkFeatureCounters(report, violations);
  checkErrorCounters(report, violations);
  checkOnboardingMilestones(report, violations);
  checkScalarCounters(report, violations);
};

const checkScalarCounters = (
  report: HourlyTelemetryReport,
  violations: Array<PlausibilityViolation>
) => {
  if (
    report.idleWakeups !== undefined &&
    report.idleWakeups > PLAUSIBILITY_BOUNDS.maxIdleWakeupsPerHour
  ) {
    violations.push({
      code: "counter-exceeded",
      field: "idleWakeups",
      message: `Idle wakeups (${report.idleWakeups}) exceed hourly bound.`,
    });
  }

  if (
    report.droppedFrames !== undefined &&
    report.droppedFrames > PLAUSIBILITY_BOUNDS.maxDroppedFramesPerHour
  ) {
    violations.push({
      code: "counter-exceeded",
      field: "droppedFrames",
      message: `Dropped frames (${report.droppedFrames}) exceed hourly bound.`,
    });
  }

  if (
    report.longTasks !== undefined &&
    report.longTasks > PLAUSIBILITY_BOUNDS.maxLongTasksPerHour
  ) {
    violations.push({
      code: "counter-exceeded",
      field: "longTasks",
      message: `Long tasks (${report.longTasks}) exceed hourly bound.`,
    });
  }

  if (report.storeSizeMb !== undefined && report.storeSizeMb > PLAUSIBILITY_BOUNDS.maxStoreSizeMb) {
    violations.push({
      code: "counter-exceeded",
      field: "storeSizeMb",
      message: `Store size (${report.storeSizeMb} MB) exceeds bound.`,
    });
  }
};

/** Validates a schema-decoded TelemetryReport against physical and temporal plausibility bounds. */
export const checkPlausible = (
  report: TelemetryReport,
  options?: PlausibilityOptions
): PlausibilityResult => {
  const nowMs = options?.now ?? Date.now();
  const violations: Array<PlausibilityViolation> = [];

  checkTimeWindow(report, nowMs, violations);
  checkUniqueHarnesses(report, violations);

  if (isHeartbeatReport(report)) {
    if (
      report.idleWakeups !== undefined &&
      report.idleWakeups > PLAUSIBILITY_BOUNDS.maxIdleWakeupsPerHour
    ) {
      violations.push({
        code: "counter-exceeded",
        field: "idleWakeups",
        message: `Idle wakeups (${report.idleWakeups}) exceed bound.`,
      });
    }

    if (
      report.memoryMb !== undefined &&
      histogramSampleCount(report.memoryMb) > HISTOGRAM_SPECS.memoryMb.maxSamplesPerHour
    ) {
      violations.push({
        code: "histogram-samples-exceeded",
        field: "memoryMb",
        message: "Heartbeat memory histogram sample count exceeds bound.",
      });
    }
  } else {
    checkUsageEntries(report.usage, violations);
    checkHourlyHistograms(report, violations);
    checkHourlyCounters(report, violations);
  }

  return violations.length === 0 ? { ok: true, violations: [] } : { ok: false, violations };
};
