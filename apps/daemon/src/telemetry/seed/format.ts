/**
 * Summary aggregation and CLI output formatting for `polaris telemetry seed` (ENG-1393).
 */
import {
  checkPlausible,
  type HourlyTelemetryReport,
  type PlausibilityViolation,
  type UtcHour,
} from "@polaris/telemetry/report";

export interface ModelTotals {
  readonly model: string;
  readonly turns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface HourSummary {
  readonly hour: UtcHour;
  readonly turns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly models: ReadonlyArray<{ readonly model: string; readonly turns: number }>;
  readonly featureCount: number;
  readonly errorCount: number;
  readonly alreadySeeded: boolean;
  readonly plausible: boolean;
  readonly violations: ReadonlyArray<PlausibilityViolation>;
}

export interface SeedSummary {
  readonly hours: number;
  readonly turns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly alreadySeeded: number;
  readonly pending: number;
  readonly implausible: number;
  readonly models: ReadonlyArray<ModelTotals>;
  readonly byHour: ReadonlyArray<HourSummary>;
}

const summarizeOneHour = (
  report: HourlyTelemetryReport,
  alreadySeeded: boolean,
  nowMs: number,
  modelTotals: Map<string, { turns: number; inputTokens: number; outputTokens: number }>
): HourSummary => {
  const hourModels = new Map<string, number>();
  let turns = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;

  for (const row of report.usage) {
    turns += row.turns;
    inputTokens += row.inputTokens;
    outputTokens += row.outputTokens;
    cacheReadTokens += row.cacheReadTokens;
    cacheWriteTokens += row.cacheWriteTokens;
    hourModels.set(row.model, (hourModels.get(row.model) ?? 0) + row.turns);

    const existing = modelTotals.get(row.model) ?? { turns: 0, inputTokens: 0, outputTokens: 0 };
    existing.turns += row.turns;
    existing.inputTokens += row.inputTokens;
    existing.outputTokens += row.outputTokens;
    modelTotals.set(row.model, existing);
  }

  const featureCount = report.features.reduce((sum, f) => sum + f.count, 0);
  const errorCount = report.errors.reduce((sum, e) => sum + e.count, 0);
  const plausibility = checkPlausible(report, { now: nowMs });

  const models = [...hourModels.entries()]
    .map(([model, count]) => ({ model, turns: count }))
    .toSorted((a, b) => b.turns - a.turns || a.model.localeCompare(b.model));

  return {
    hour: report.hour,
    turns,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    models,
    featureCount,
    errorCount,
    alreadySeeded,
    plausible: plausibility.ok,
    violations: plausibility.violations,
  };
};

/** Computes per-hour and grand totals across folded Telemetry Reports. */
export const summarizeSeedReports = (
  reports: ReadonlyArray<HourlyTelemetryReport>,
  seededHours: ReadonlySet<UtcHour>,
  nowMs: number
): SeedSummary => {
  const modelTotals = new Map<
    string,
    { turns: number; inputTokens: number; outputTokens: number }
  >();

  const byHour: Array<HourSummary> = [];
  let turns = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let alreadySeeded = 0;
  let pending = 0;
  let implausible = 0;

  for (const report of reports) {
    const isSeeded = seededHours.has(report.hour);
    const entry = summarizeOneHour(report, isSeeded, nowMs, modelTotals);
    byHour.push(entry);
    turns += entry.turns;
    inputTokens += entry.inputTokens;
    outputTokens += entry.outputTokens;
    cacheReadTokens += entry.cacheReadTokens;
    cacheWriteTokens += entry.cacheWriteTokens;

    if (entry.alreadySeeded) alreadySeeded += 1;
    else if (!entry.plausible) implausible += 1;
    else pending += 1;
  }

  const models: Array<ModelTotals> = [...modelTotals.entries()]
    .map(([model, totals]) => ({ model, ...totals }))
    .toSorted(
      (a, b) =>
        b.turns - a.turns || b.outputTokens - a.outputTokens || a.model.localeCompare(b.model)
    );

  return {
    hours: reports.length,
    turns,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    alreadySeeded,
    pending,
    implausible,
    models,
    byHour,
  };
};

const formatHourLine = (entry: HourSummary): string => {
  const modelText =
    entry.models.length === 0
      ? "none"
      : entry.models.map((m) => `${m.model}:${m.turns}`).join(", ");

  const parts = [
    entry.hour,
    `turns=${entry.turns}`,
    `tokens=${entry.inputTokens}/${entry.outputTokens}`,
    `models=${modelText}`,
  ];

  if (entry.featureCount > 0) parts.push(`features=${entry.featureCount}`);

  if (entry.errorCount > 0) parts.push(`errors=${entry.errorCount}`);

  if (entry.alreadySeeded) parts.push("[already seeded]");
  else if (!entry.plausible) {
    parts.push(`[implausible: ${entry.violations.map((v) => v.code).join(",")}]`);
  }

  return parts.join("  ");
};

export interface FormatDryRunInput {
  readonly sinceHour: UtcHour;
  readonly untilHour: UtcHour;
  readonly installationId: string | null;
  readonly summary: SeedSummary;
  readonly elapsedMs: number;
}

/** Formats human-readable `--dry-run` output (per-hour summaries, Models, and totals). */
export const formatDryRunOutput = (input: FormatDryRunInput): string => {
  const { sinceHour, untilHour, installationId, summary, elapsedMs } = input;

  const lines: Array<string> = [
    "Dry run: no Telemetry Reports sent.",
    `Window: ${sinceHour} .. ${untilHour}`,
    `Seed Installation ID: ${installationId ?? "(not created yet — run `polaris telemetry seed --print-id` to generate)"}`,
  ];

  if (summary.byHour.length > 0) {
    lines.push("");

    for (const entry of summary.byHour) lines.push(formatHourLine(entry));
  }

  lines.push("");
  lines.push(
    `Total: ${summary.hours} hours, ${summary.turns} turns, ${summary.inputTokens} input / ${summary.outputTokens} output tokens (${summary.pending} pending, ${summary.alreadySeeded} already seeded, ${summary.implausible} implausible)`
  );

  if (summary.models.length > 0) {
    const modelSummary = summary.models
      .map((m) => `${m.model} (${m.turns} turns, ${m.outputTokens} out)`)
      .join(", ");

    lines.push(`Models: ${modelSummary}`);
  }

  lines.push(`Elapsed: ${elapsedMs} ms`);

  return lines.join("\n");
};

export interface FormatSendInput {
  readonly sinceHour: UtcHour;
  readonly untilHour: UtcHour;
  readonly installationId: string | null;
  readonly summary: SeedSummary;
  readonly sent: number;
  readonly skipped: number;
  readonly conflicts: number;
  readonly rejected: number;
  readonly implausible: number;
  readonly failed: number;
  readonly elapsedMs: number;
  readonly error: string | null;
}

/** Formats human-readable summary after a live seed run. */
export const formatSendOutput = (input: FormatSendInput): string => {
  const lines = [
    `Window: ${input.sinceHour} .. ${input.untilHour}`,
    `Seed Installation ID: ${input.installationId ?? "(none)"}`,
    `Seeded ${input.sent} Telemetry Reports (${input.skipped} already seeded, ${input.conflicts} conflicts, ${input.rejected} rejected, ${input.implausible} implausible, ${input.failed} failed) across ${input.summary.turns} turns in ${input.elapsedMs} ms.`,
  ];

  if (input.error !== null) lines.push(`Error: ${input.error}`);

  return lines.join("\n");
};
