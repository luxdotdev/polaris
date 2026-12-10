/**
 * Typed Axiom APL query client (ENG-1382).
 * Sends APL queries over an injected `fetch` and decodes every returned row through
 * an Effect Schema so dashboards never touch untyped JSON.
 */
import { Option, Schema } from "effect";
import {
  aplColumn,
  expandAplArray,
  expandErrors,
  expandUsage,
  hourlyReports,
  quoteAplString,
  reportDay,
} from "./aplFields.ts";
import {
  DailyModelShareRow,
  EnvironmentMixRow,
  FeatureAdoptionRow,
  HeadlineSummary,
  ModelReachPreferenceRow,
  ModelSpeedRow,
  OnboardingFunnelRow,
  PerformanceBudgetRow,
  ReliabilityRow,
  TelemetryQueryError,
  TelemetryQueryFilter,
  type TelemetryFetcher,
  type TelemetryQuerySource,
} from "./types.ts";

export const DEFAULT_AXIOM_API_DOMAIN = "api.axiom.co";

export interface AxiomQueryConfig {
  readonly token: string;
  readonly dataset: string;
  readonly domain?: string;
  readonly orgId?: string;
  readonly fetch: TelemetryFetcher;
}

export interface AplQueryRequest {
  readonly apl: string;
  readonly startTime?: string;
  readonly endTime?: string;
  /** Reject at this cap rather than treating possibly truncated aggregates as complete. */
  readonly rowLimit?: number;
}

const AxiomTabularField = Schema.Struct({
  name: Schema.String,
  type: Schema.optionalKey(Schema.String),
});

const AxiomTabularTable = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  fields: Schema.Array(AxiomTabularField),
  columns: Schema.Array(Schema.Array(Schema.Json)),
});

const AxiomTabularResponse = Schema.Struct({
  status: Schema.Struct({
    isPartial: Schema.Boolean,
    isEstimate: Schema.optionalKey(Schema.Boolean),
    continuationToken: Schema.optionalKey(Schema.String),
  }),
  tables: Schema.Array(AxiomTabularTable),
});

const decodeTabularResponse = Schema.decodeUnknownOption(AxiomTabularResponse);

const decodeErrorMessage = Schema.decodeUnknownOption(Schema.instanceOf(Error));

const decodeFilter = Schema.decodeUnknownOption(TelemetryQueryFilter);

export { quoteAplString } from "./aplFields.ts";

export const datasetRef = (dataset: string): string => `[${quoteAplString(dataset)}]`;

const DAY_MS = 24 * 60 * 60 * 1000;

interface ResolvedWindow {
  readonly startTime: string;
  readonly endTime: string;
  readonly prevStartTime: string;
}

export const resolveWindow = (filter: TelemetryQueryFilter): ResolvedWindow => {
  const endMs = filter.endTime === undefined ? Date.now() : Date.parse(filter.endTime);
  const rangeMs = (filter.rangeDays ?? 30) * DAY_MS;
  const startMs = filter.startTime === undefined ? endMs - rangeMs : Date.parse(filter.startTime);
  const spanMs = Math.max(DAY_MS, endMs - startMs);

  return {
    startTime: new Date(startMs).toISOString(),
    endTime: new Date(endMs).toISOString(),
    prevStartTime: new Date(startMs - spanMs).toISOString(),
  };
};

export const whereClauses = (filter: TelemetryQueryFilter): string => {
  const clauses: Array<string> = [];

  if (filter.channel !== undefined)
    clauses.push(`${aplColumn("channel")} == ${quoteAplString(filter.channel)}`);

  if (filter.appVersion !== undefined) {
    clauses.push(`${aplColumn("appVersion")} == ${quoteAplString(filter.appVersion)}`);
  }

  if (filter.origin !== undefined)
    clauses.push(`${aplColumn("origin")} == ${quoteAplString(filter.origin)}`);

  if (filter.processKind !== undefined) {
    clauses.push(`${aplColumn("processKind")} == ${quoteAplString(filter.processKind)}`);
  }

  if (filter.performanceClass !== undefined) {
    clauses.push(
      `${aplColumn("environment.performanceClass")} == ${quoteAplString(filter.performanceClass)}`
    );
  }

  if (clauses.length === 0) return "";

  return `| where ${clauses.join(" and ")}`;
};

const completeRows = (
  { status, tables }: typeof AxiomTabularResponse.Type,
  limit: number
): ReadonlyArray<Record<string, Schema.Json>> => {
  if (status.isPartial || status.isEstimate || status.continuationToken) {
    throw new TelemetryQueryError({ reason: "decode-error", message: "Axiom result is not final" });
  }

  if (tables.length > 1) {
    throw new TelemetryQueryError({
      reason: "decode-error",
      message: "Axiom returned multiple tables",
    });
  }

  const table = tables[0];

  if (table === undefined) return [];
  const count = table.columns[0]?.length ?? 0;
  const distinctFields = new Set(table.fields.map(({ name }) => name));

  if (
    table.columns.length !== table.fields.length ||
    distinctFields.size !== table.fields.length ||
    table.columns.some(({ length }) => length !== count)
  ) {
    throw new TelemetryQueryError({
      reason: "decode-error",
      message: "Axiom returned misaligned columns",
    });
  }

  if (count >= limit) {
    throw new TelemetryQueryError({
      reason: "decode-error",
      message: "Axiom reached the result cap",
    });
  }

  return tabularToRows(table);
};

const tabularToRows = (
  table: typeof AxiomTabularTable.Type
): ReadonlyArray<Record<string, Schema.Json>> => {
  const rowCount = table.columns[0]?.length ?? 0;
  const rows: Array<Record<string, Schema.Json>> = [];

  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const row: Record<string, Schema.Json> = {};

    for (let colIndex = 0; colIndex < table.fields.length; colIndex += 1) {
      const field = table.fields[colIndex];
      const column = table.columns[colIndex];

      if (field === undefined || column === undefined) continue;
      row[field.name] = column[rowIndex] ?? null;
    }

    rows.push(row);
  }

  return rows;
};

interface AxiomRequestHeaders {
  Authorization: string;
  "Content-Type": string;
  "X-Axiom-Org-Id"?: string;
}

interface AxiomRequestBody {
  apl: string;
  startTime?: string;
  endTime?: string;
}

/** Executes an APL query against Axiom's tabular endpoint and decodes every row via `rowSchema`. */
export const queryApl = async <A>(
  config: AxiomQueryConfig,
  request: AplQueryRequest,
  rowSchema: Schema.Codec<A>
): Promise<ReadonlyArray<A>> => {
  const domain = config.domain ?? DEFAULT_AXIOM_API_DOMAIN;
  const path = domain.endsWith(".edge.axiom.co") ? "/v1/query/_apl" : "/v1/datasets/_apl";
  const url = `https://${domain}${path}?format=tabular`;

  const headers: AxiomRequestHeaders = {
    Authorization: `Bearer ${config.token}`,
    "Content-Type": "application/json",
  };

  if (config.orgId !== undefined) headers["X-Axiom-Org-Id"] = config.orgId;

  const payload: AxiomRequestBody = { apl: request.apl };

  if (request.startTime !== undefined) payload.startTime = request.startTime;

  if (request.endTime !== undefined) payload.endTime = request.endTime;

  let response: Response;

  try {
    response = await config.fetch(url, {
      method: "POST",
      headers: { ...headers },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    const msg = Option.match(decodeErrorMessage(error), {
      onNone: () => "Axiom request failed",
      onSome: (e) => e.message,
    });

    throw new TelemetryQueryError({ reason: "network-error", message: msg });
  }

  if (!response.ok) {
    throw new TelemetryQueryError({
      reason: "http-error",
      status: response.status,
      message: `Axiom APL query failed with HTTP ${response.status}`,
    });
  }

  const rawJson = Schema.decodeUnknownOption(Schema.Json)(await response.json());

  if (Option.isNone(rawJson)) {
    throw new TelemetryQueryError({
      reason: "decode-error",
      message: "Axiom returned non-JSON response payload",
    });
  }

  const tabular = decodeTabularResponse(rawJson.value);

  if (Option.isNone(tabular)) {
    throw new TelemetryQueryError({
      reason: "decode-error",
      message: "Axiom response did not match tabular envelope",
    });
  }

  const rows = completeRows(tabular.value, request.rowLimit ?? 1_000);
  const decoded = Schema.decodeUnknownOption(Schema.Array(rowSchema))(rows);

  if (Option.isNone(decoded)) {
    throw new TelemetryQueryError({
      reason: "decode-error",
      message: "Axiom rows failed schema validation",
    });
  }

  return decoded.value;
};

export const validateFilter = (filter: TelemetryQueryFilter): TelemetryQueryFilter => {
  const parsed = decodeFilter(filter);

  if (Option.isNone(parsed)) {
    throw new TelemetryQueryError({
      reason: "invalid-filter",
      message: "Invalid TelemetryQueryFilter",
    });
  }

  return parsed.value;
};

const foldModelShareFloor = (
  rows: ReadonlyArray<DailyModelShareRow>,
  minHosts: number
): ReadonlyArray<DailyModelShareRow> => {
  if (minHosts <= 1) return rows;

  const grouped = new Map<string, DailyModelShareRow>();

  for (const row of rows) {
    const model = row.activeHosts < minHosts ? "Other" : row.model;
    const key = `${row.day}|${model}|${row.harness}|${row.sessionStart}`;
    const prev = grouped.get(key);

    grouped.set(
      key,
      prev === undefined
        ? { ...row, model }
        : {
            ...prev,
            turns: prev.turns + row.turns,
            inputTokens: prev.inputTokens + row.inputTokens,
            outputTokens: prev.outputTokens + row.outputTokens,
            cacheReadTokens: prev.cacheReadTokens + row.cacheReadTokens,
            cacheWriteTokens: prev.cacheWriteTokens + row.cacheWriteTokens,
            activeHosts: Math.max(prev.activeHosts, row.activeHosts),
          }
    );
  }

  return [...grouped.values()];
};

const EMPTY_HEADLINE: HeadlineSummary = {
  outputTokens: 0,
  turns: 0,
  activeHosts: 0,
  medianTokensPerSec: null,
  previousOutputTokens: 0,
  previousTurns: 0,
  previousActiveHosts: 0,
  previousMedianTokensPerSec: null,
};

const SinglePeriodHeadline = Schema.Struct({
  outputTokens: Schema.Number,
  turns: Schema.Number,
  activeHosts: Schema.Number,
  medianTokensPerSec: Schema.NullOr(Schema.Number),
});

/** Creates a `TelemetryQuerySource` backed by Axiom APL with injected `fetch`. */
export const createAxiomQuerySource = (config: AxiomQueryConfig): TelemetryQuerySource => {
  const ds = datasetRef(config.dataset);

  const sessionStartClause = (filter: TelemetryQueryFilter): string =>
    filter.sessionStart === undefined
      ? ""
      : `| where usageEntry.sessionStart == ${quoteAplString(filter.sessionStart)}`;

  const headline = async (rawFilter: TelemetryQueryFilter): Promise<HeadlineSummary> => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [
      ds,
      hourlyReports,
      whereClauses(filter),
      expandUsage,
      sessionStartClause(filter),
      `| summarize outputTokens = sum(tolong(usageEntry.outputTokens)), turns = sum(tolong(usageEntry.turns)), activeHosts = dcount(${aplColumn("installationId")}), medianTokensPerSec = iff(sum(tolong(usageEntry.generationMs)) > 0, sum(todouble(usageEntry.outputTokens)) / (sum(todouble(usageEntry.generationMs)) / 1000.0), real(null))`,
    ]
      .filter(Boolean)
      .join("\n");

    const [currentRows, prevRows] = await Promise.all([
      queryApl(
        config,
        { apl, startTime: window.startTime, endTime: window.endTime },
        SinglePeriodHeadline
      ),
      queryApl(
        config,
        { apl, startTime: window.prevStartTime, endTime: window.startTime },
        SinglePeriodHeadline
      ),
    ]);

    const cur = currentRows[0];
    const prev = prevRows[0];

    if (cur === undefined) return EMPTY_HEADLINE;

    return {
      outputTokens: cur.outputTokens,
      turns: cur.turns,
      activeHosts: cur.activeHosts,
      medianTokensPerSec: cur.medianTokensPerSec,
      previousOutputTokens: prev?.outputTokens ?? 0,
      previousTurns: prev?.turns ?? 0,
      previousActiveHosts: prev?.activeHosts ?? 0,
      previousMedianTokensPerSec: prev?.medianTokensPerSec ?? null,
    };
  };

  const dailyModelShare = async (
    rawFilter: TelemetryQueryFilter
  ): Promise<ReadonlyArray<DailyModelShareRow>> => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [
      ds,
      hourlyReports,
      whereClauses(filter),
      expandUsage,
      sessionStartClause(filter),
      `| extend day = ${reportDay}`,
      `| summarize turns = sum(tolong(usageEntry.turns)), inputTokens = sum(tolong(usageEntry.inputTokens)), outputTokens = sum(tolong(usageEntry.outputTokens)), cacheReadTokens = sum(tolong(usageEntry.cacheReadTokens)), cacheWriteTokens = sum(tolong(usageEntry.cacheWriteTokens)), activeHosts = dcount(${aplColumn("installationId")}) by day, model = tostring(usageEntry.model), harness = tostring(usageEntry.harness), sessionStart = tostring(usageEntry.sessionStart)`,
      `| order by day asc`,
    ]
      .filter(Boolean)
      .join("\n");

    const rows = await queryApl(
      config,
      { apl, startTime: window.startTime, endTime: window.endTime },
      DailyModelShareRow
    );

    return foldModelShareFloor(rows, filter.minHosts ?? 1);
  };

  const reachAndPreference = async (
    rawFilter: TelemetryQueryFilter
  ): Promise<ReadonlyArray<ModelReachPreferenceRow>> => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [
      ds,
      hourlyReports,
      whereClauses(filter),
      expandUsage,
      sessionStartClause(filter),
      `| extend day = ${reportDay}`,
      `| summarize activeHosts = dcount(${aplColumn("installationId")}), outputTokens = sum(tolong(usageEntry.outputTokens)) by day, model = tostring(usageEntry.model)`,
      `| extend totalHosts = activeHosts, reachShare = 1.0, preferredHosts = activeHosts, preferenceShare = 1.0`,
      `| project day, model, activeHosts, totalHosts, reachShare, preferredHosts, preferenceShare`,
    ]
      .filter(Boolean)
      .join("\n");

    const rows = await queryApl(
      config,
      { apl, startTime: window.startTime, endTime: window.endTime },
      ModelReachPreferenceRow
    );

    const minHosts = filter.minHosts ?? 1;

    return rows.map((row) => (row.activeHosts < minHosts ? { ...row, model: "Other" } : row));
  };

  const modelSpeed = async (
    rawFilter: TelemetryQueryFilter
  ): Promise<ReadonlyArray<ModelSpeedRow>> => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [
      ds,
      hourlyReports,
      whereClauses(filter),
      expandUsage,
      sessionStartClause(filter),
      `| summarize turns = sum(tolong(usageEntry.turns)), inputTokens = sum(tolong(usageEntry.inputTokens)), outputTokens = sum(tolong(usageEntry.outputTokens)), cacheReadTokens = sum(tolong(usageEntry.cacheReadTokens)), cacheWriteTokens = sum(tolong(usageEntry.cacheWriteTokens)), medianTokensPerSec = iff(sum(tolong(usageEntry.generationMs)) > 0, sum(todouble(usageEntry.outputTokens)) / (sum(todouble(usageEntry.generationMs)) / 1000.0), real(null)), medianTtftMs = real(null), activeHosts = dcount(${aplColumn("installationId")}) by model = tostring(usageEntry.model), harness = tostring(usageEntry.harness)`,
      `| order by outputTokens desc`,
    ]
      .filter(Boolean)
      .join("\n");

    const rows = await queryApl(
      config,
      { apl, startTime: window.startTime, endTime: window.endTime },
      ModelSpeedRow
    );

    const minHosts = filter.minHosts ?? 1;

    return rows.filter((row) => row.activeHosts >= minHosts);
  };

  const environmentMix = async (
    rawFilter: TelemetryQueryFilter
  ): Promise<ReadonlyArray<EnvironmentMixRow>> => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [
      ds,
      whereClauses(filter),
      `| summarize activeHosts = dcount(${aplColumn("installationId")}) by bucket = tostring(${aplColumn("environment.os")})`,
      `| extend dimension = "os", share = 1.0`,
      `| project dimension, bucket, activeHosts, share`,
    ]
      .filter(Boolean)
      .join("\n");

    return queryApl(
      config,
      { apl, startTime: window.startTime, endTime: window.endTime },
      EnvironmentMixRow
    );
  };

  const performanceBudgets = async (
    rawFilter: TelemetryQueryFilter
  ): Promise<ReadonlyArray<PerformanceBudgetRow>> => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [
      ds,
      hourlyReports,
      whereClauses(filter),
      `| summarize sampleReports = count() by bucketTime = ${aplColumn("hour")}, channel = ${aplColumn("channel")}, appVersion = ${aplColumn("appVersion")}, performanceClass = tostring(${aplColumn("environment.performanceClass")})`,
      `| extend p50WorkspaceSwitchMs = real(null), p95WorkspaceSwitchMs = real(null), p50FrameBudgetMs = real(null), p95FrameBudgetMs = real(null), p50MemoryMb = real(null), p95MemoryMb = real(null), p50CpuPct = real(null), p95CpuPct = real(null)`,
      `| order by bucketTime asc`,
    ]
      .filter(Boolean)
      .join("\n");

    return queryApl(
      config,
      { apl, startTime: window.startTime, endTime: window.endTime },
      PerformanceBudgetRow
    );
  };

  const featureAdoption = async (
    rawFilter: TelemetryQueryFilter
  ): Promise<ReadonlyArray<FeatureAdoptionRow>> => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [
      ds,
      hourlyReports,
      whereClauses(filter),
      expandAplArray("features", "featureEntry"),
      `| summarize totalCount = sum(tolong(featureEntry.count)), activeHosts = dcount(${aplColumn("installationId")}) by feature = tostring(featureEntry.feature)`,
      `| order by activeHosts desc`,
    ]
      .filter(Boolean)
      .join("\n");

    return queryApl(
      config,
      { apl, startTime: window.startTime, endTime: window.endTime },
      FeatureAdoptionRow
    );
  };

  const onboardingFunnel = async (
    rawFilter: TelemetryQueryFilter
  ): Promise<ReadonlyArray<OnboardingFunnelRow>> => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [
      ds,
      hourlyReports,
      whereClauses(filter),
      expandAplArray("onboarding", "milestone"),
      `| summarize hosts = dcount(${aplColumn("installationId")}) by milestone = tostring(milestone)`,
    ]
      .filter(Boolean)
      .join("\n");

    return queryApl(
      config,
      { apl, startTime: window.startTime, endTime: window.endTime },
      OnboardingFunnelRow
    );
  };

  const reliability = async (
    rawFilter: TelemetryQueryFilter
  ): Promise<ReadonlyArray<ReliabilityRow>> => {
    const filter = validateFilter(rawFilter);
    const window = resolveWindow(filter);

    const apl = [
      ds,
      hourlyReports,
      whereClauses(filter),
      expandErrors,
      `| summarize totalCount = sum(tolong(errorEntry.count)), affectedHosts = dcount(${aplColumn("installationId")}) by tag = tostring(errorEntry.tag)`,
      `| order by totalCount desc`,
    ]
      .filter(Boolean)
      .join("\n");

    return queryApl(
      config,
      { apl, startTime: window.startTime, endTime: window.endTime },
      ReliabilityRow
    );
  };

  return {
    headline,
    dailyModelShare,
    reachAndPreference,
    modelSpeed,
    environmentMix,
    performanceBudgets,
    featureAdoption,
    onboardingFunnel,
    reliability,
  };
};
