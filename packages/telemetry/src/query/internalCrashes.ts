import { Schema } from "effect";
import { aplColumn, reportDay } from "./aplFields.ts";
import type { CrashReport } from "../crash.ts";
import { ErrorTag, type TelemetryReport } from "../schema.ts";
import {
  datasetRef,
  queryApl,
  quoteAplString,
  resolveWindow,
  validateFilter,
  whereClauses,
  type AxiomQueryConfig,
} from "./axiom.ts";
import { resolveBounds } from "./fixtureSource.ts";
import type { TelemetryQueryFilter } from "./types.ts";

export const CRASH_RETENTION_DAYS = 30;

export type CrashDimension = "day" | "channel";

/** The fields used for counting; stack frames never enter a dashboard result. */
export type StoredCrash = Omit<CrashReport, "frames"> & {
  readonly reportId: string;
  readonly installationId: string;
};

const CrashCountRow = Schema.Struct({
  bucket: Schema.String,
  tag: ErrorTag,
  totalCount: Schema.Number,
  affectedHosts: Schema.Number,
});

export type CrashCountRow = typeof CrashCountRow.Type;

export type CrashesBy = (
  filter: TelemetryQueryFilter,
  dimension: CrashDimension
) => Promise<ReadonlyArray<CrashCountRow>>;

/** Crash rows have no origin field: the standalone collection is live only. */
export const createAxiomCrashesBy =
  (config: AxiomQueryConfig): CrashesBy =>
  async (rawFilter, dimension) => {
    const { origin, performanceClass, ...filter } = validateFilter(rawFilter);

    if (origin === "seed") return [];
    const window = resolveWindow(filter);

    const bucket = dimension === "day" ? reportDay : `tostring(${aplColumn("channel")})`;

    const apl = [
      datasetRef(config.dataset),
      whereClauses(filter),
      performanceClass === undefined
        ? ""
        : `| where ${aplColumn("performanceClass")} == ${quoteAplString(performanceClass)}`,
      `| extend crashReportId = ${aplColumn("reportId")}`,
      `| where isnotempty(crashReportId)`,
      `| summarize by crashReportId, host = ${aplColumn("installationId")}, bucket = ${bucket}, tag = tostring(${aplColumn("tag")})`,
      `| summarize reports = count() by bucket, tag, host`,
      `| summarize totalCount = sum(reports), affectedHosts = count() by bucket, tag`,
      `| order by bucket asc, totalCount desc`,
    ]
      .filter(Boolean)
      .join("\n");

    return queryApl(
      config,
      { apl, startTime: window.startTime, endTime: window.endTime },
      CrashCountRow
    );
  };

const matches = (report: StoredCrash, filter: TelemetryQueryFilter) =>
  (filter.channel === undefined || report.channel === filter.channel) &&
  (filter.appVersion === undefined || report.appVersion === filter.appVersion) &&
  (filter.performanceClass === undefined || report.performanceClass === filter.performanceClass) &&
  (filter.processKind === undefined || report.processKind === filter.processKind);

export const createFixtureCrashesBy =
  (telemetry: ReadonlyArray<TelemetryReport>, crashes: ReadonlyArray<StoredCrash>): CrashesBy =>
  async (filter, dimension) => {
    if (filter.origin === "seed") return [];
    const { startMs, endMs } = resolveBounds(telemetry, filter);

    const counts = new Map<
      string,
      { bucket: string; tag: ErrorTag; reports: Set<string>; hosts: Set<string> }
    >();

    for (const crash of crashes) {
      const hour = Date.parse(crash.hour);

      if (hour < startMs || hour >= endMs || !matches(crash, filter)) continue;
      const bucket = dimension === "channel" ? crash.channel : crash.hour.slice(0, 10);
      const key = `${bucket}|${crash.tag}`;

      const row = counts.get(key) ?? {
        bucket,
        tag: crash.tag,
        reports: new Set<string>(),
        hosts: new Set<string>(),
      };

      row.reports.add(crash.reportId);
      row.hosts.add(crash.installationId);
      counts.set(key, row);
    }

    return [...counts.values()]
      .map(({ bucket, tag, reports, hosts }) => ({
        bucket,
        tag,
        totalCount: reports.size,
        affectedHosts: hosts.size,
      }))
      .sort((a, b) => a.bucket.localeCompare(b.bucket) || b.totalCount - a.totalCount);
  };
