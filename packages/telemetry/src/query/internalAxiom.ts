/**
 * The internal dashboard queries over Axiom APL (ENG-1389). Histograms come back as one summed
 * column per bucket index, so no query collects per-Report lists.
 */
import { Schema } from "effect";
import { HISTOGRAM_SPECS, type HistogramName } from "../histograms.ts";
import { ErrorTag, SessionStartKind } from "../schema.ts";
import {
  aplColumn,
  expandErrors,
  expandUsage,
  hourlyReports,
  reportDay,
  reportHistogram,
} from "./aplFields.ts";
import {
  datasetRef,
  queryApl,
  quoteAplString,
  resolveWindow,
  validateFilter,
  whereClauses,
  type AxiomQueryConfig,
} from "./axiom.ts";
import {
  BUDGET_HISTOGRAMS,
  type BreakdownDimension,
  type BudgetHistogramsRow,
  type ErrorBreakdownRow,
  type InternalTelemetryQuerySource,
  type LatencyDimension,
  type LatencyHistogramsRow,
  type ReportingHostsRow,
} from "./internal.ts";
import type { TelemetryQueryFilter } from "./types.ts";

const LATENCY_HISTOGRAMS = ["ttftMs", "tokensPerSec", "turnDurationMs"] as const;

const LATENCY_KEYS: Record<LatencyDimension, string> = {
  model: "tostring(usageEntry.model)",
  harness: "tostring(usageEntry.harness)",
  performanceClass: `tostring(${aplColumn("environment.performanceClass")})`,
  channel: `tostring(${aplColumn("channel")})`,
};

const BREAKDOWN_KEYS: Record<BreakdownDimension, string> = {
  day: reportDay,
  channel: `tostring(${aplColumn("channel")})`,
  performanceClass: `tostring(${aplColumn("environment.performanceClass")})`,
  appVersion: `tostring(${aplColumn("appVersion")})`,
};

/** `name_0 = sum(tolong(path[0])), …` for every bucket of one histogram. */
export const bucketSums = (name: HistogramName, path: string): ReadonlyArray<string> =>
  Array.from(
    { length: HISTOGRAM_SPECS[name].bounds.length + 1 },
    (_, i) => `${name}_${i} = sum(tolong(${path}[${i}]))`
  );

const Row = Schema.Record(Schema.String, Schema.Json);

type Row = typeof Row.Type;

const isNumber = Schema.is(Schema.Number);

const isString = Schema.is(Schema.String);

const num = (row: Row, key: string): number => {
  const value = row[key];

  return isNumber(value) ? value : 0;
};

const str = (row: Row, key: string): string => {
  const value = row[key];

  return isString(value) ? value : "";
};

const counts = (row: Row, name: HistogramName): ReadonlyArray<number> =>
  Array.from({ length: HISTOGRAM_SPECS[name].bounds.length + 1 }, (_, i) =>
    num(row, `${name}_${i}`)
  );

const decodeErrorTag = Schema.decodeUnknownSync(ErrorTag);

const sessionStartClause = (filter: TelemetryQueryFilter): string =>
  filter.sessionStart === undefined
    ? ""
    : `| where usageEntry.sessionStart == ${quoteAplString(filter.sessionStart)}`;

/** The internal queries over Axiom APL with an injected `fetch`. */
export const createAxiomInternalQuerySource = (
  config: AxiomQueryConfig
): InternalTelemetryQuerySource => {
  const ds = datasetRef(config.dataset);

  const run = async (rawFilter: TelemetryQueryFilter, lines: ReadonlyArray<string>) => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [ds, hourlyReports, whereClauses(filter), ...lines].filter(Boolean).join("\n");

    return queryApl(config, { apl, startTime: window.startTime, endTime: window.endTime }, Row);
  };

  const latencyBy = async (
    filter: TelemetryQueryFilter,
    dimension: LatencyDimension
  ): Promise<ReadonlyArray<LatencyHistogramsRow>> => {
    const sums = LATENCY_HISTOGRAMS.flatMap((name) =>
      bucketSums(name, `usageEntry.${name}.counts`)
    );

    const rows = await run(filter, [
      expandUsage,
      sessionStartClause(filter),
      `| summarize turns = sum(tolong(usageEntry.turns)), activeHosts = dcount(${aplColumn("installationId")}), ${sums.join(", ")} by bucket = ${LATENCY_KEYS[dimension]}`,
    ]);

    const minHosts = filter.minHosts ?? 1;

    return rows
      .map((row) => ({
        bucket: str(row, "bucket"),
        turns: num(row, "turns"),
        activeHosts: num(row, "activeHosts"),
        ttftMs: counts(row, "ttftMs"),
        tokensPerSec: counts(row, "tokensPerSec"),
        turnDurationMs: counts(row, "turnDurationMs"),
      }))
      .filter((row) => row.activeHosts >= minHosts)
      .sort((a, b) => b.turns - a.turns);
  };

  const budgetsBy = async (
    filter: TelemetryQueryFilter,
    dimension: BreakdownDimension
  ): Promise<ReadonlyArray<BudgetHistogramsRow>> => {
    const sums = BUDGET_HISTOGRAMS.flatMap((name) => bucketSums(name, `${name}Counts`));

    const rows = await run(filter, [
      ...BUDGET_HISTOGRAMS.map(reportHistogram),
      `| summarize reports = count(), activeHosts = dcount(${aplColumn("installationId")}), droppedFrames = sum(tolong(${aplColumn("droppedFrames", "0")})), longTasks = sum(tolong(${aplColumn("longTasks", "0")})), ${sums.join(", ")} by bucket = ${BREAKDOWN_KEYS[dimension]}`,
      `| order by bucket asc`,
    ]);

    return rows.map((row) => ({
      bucket: str(row, "bucket"),
      reports: num(row, "reports"),
      activeHosts: num(row, "activeHosts"),
      droppedFrames: num(row, "droppedFrames"),
      longTasks: num(row, "longTasks"),
      workspaceSwitchMs: counts(row, "workspaceSwitchMs"),
      frameBudgetMs: counts(row, "frameBudgetMs"),
      memoryMb: counts(row, "memoryMb"),
      cpuPct: counts(row, "cpuPct"),
      startupMs: counts(row, "startupMs"),
    }));
  };

  const errorsBy = async (
    filter: TelemetryQueryFilter,
    dimension: BreakdownDimension
  ): Promise<ReadonlyArray<ErrorBreakdownRow>> => {
    const rows = await run(filter, [
      expandErrors,
      `| summarize totalCount = sum(tolong(errorEntry.count)), affectedHosts = dcount(${aplColumn("installationId")}) by bucket = ${BREAKDOWN_KEYS[dimension]}, tag = tostring(errorEntry.tag)`,
      `| order by bucket asc, totalCount desc`,
    ]);

    return rows.map((row) => ({
      bucket: str(row, "bucket"),
      tag: decodeErrorTag(str(row, "tag")),
      totalCount: num(row, "totalCount"),
      affectedHosts: num(row, "affectedHosts"),
    }));
  };

  const reportingHostsBy = async (
    filter: TelemetryQueryFilter,
    dimension: BreakdownDimension
  ): Promise<ReadonlyArray<ReportingHostsRow>> => {
    const rows = await run(filter, [
      `| summarize by host = ${aplColumn("installationId")}, bucket = ${BREAKDOWN_KEYS[dimension]}`,
      `| summarize activeHosts = count() by bucket`,
      `| order by bucket asc`,
    ]);

    return rows.map((row) => ({
      bucket: str(row, "bucket"),
      activeHosts: num(row, "activeHosts"),
    }));
  };

  return { latencyBy, budgetsBy, errorsBy, reportingHostsBy };
};

const ModelShareBySessionStartRow = Schema.Struct({
  day: Schema.String,
  model: Schema.String,
  harness: Schema.String,
  sessionStart: SessionStartKind,
  turns: Schema.Number,
  outputTokens: Schema.Number,
});

export type ModelShareBySessionStartRow = typeof ModelShareBySessionStartRow.Type;

const SHARE_CHUNK_MS = 7 * 24 * 60 * 60 * 1000;

const SHARE_ROW_LIMIT = 50_000;

/** Keep the per-day, per-starter series below the tabular result cap. */
export const createAxiomModelShareBySessionStart =
  (config: AxiomQueryConfig) =>
  async (rawFilter: TelemetryQueryFilter): Promise<ReadonlyArray<ModelShareBySessionStartRow>> => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [
      datasetRef(config.dataset),
      hourlyReports,
      whereClauses(filter),
      expandUsage,
      sessionStartClause(filter),
      `| summarize turns = sum(tolong(usageEntry.turns)), outputTokens = sum(tolong(usageEntry.outputTokens)) by day = ${BREAKDOWN_KEYS.day}, model = tostring(usageEntry.model), harness = tostring(usageEntry.harness), sessionStart = tostring(usageEntry.sessionStart)`,
      `| limit ${SHARE_ROW_LIMIT}`,
    ]
      .filter(Boolean)
      .join("\n");

    const endMs = Date.parse(window.endTime);
    const rows: Array<ModelShareBySessionStartRow> = [];

    for (let start = Date.parse(window.startTime); start < endMs; start += SHARE_CHUNK_MS) {
      const startTime = new Date(start).toISOString();
      const endTime = new Date(Math.min(start + SHARE_CHUNK_MS, endMs)).toISOString();

      rows.push(
        ...(await queryApl(
          config,
          { apl, startTime, endTime, rowLimit: SHARE_ROW_LIMIT },
          ModelShareBySessionStartRow
        ))
      );
    }

    return rows;
  };
