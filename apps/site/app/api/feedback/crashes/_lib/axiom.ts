import { CrashSignature } from "@polaris/feedback";
import {
  AppVersion,
  CrashFrame,
  ErrorTag,
  ProcessKind,
  TelemetryChannel,
} from "@polaris/telemetry";
import {
  aplColumn,
  datasetRef,
  queryApl,
  quoteAplString,
  type AxiomQueryConfig,
} from "@polaris/telemetry/query";
import { Schema } from "effect";

const DAY_MS = 24 * 60 * 60 * 1000;

const SUMMARY_LIMIT = 1_000;

const BREAKDOWN_LIMIT = 5_000;

const PositiveCount = Schema.Int.check(Schema.isGreaterThan(0));

const SummaryRow = Schema.Struct({
  signature: CrashSignature,
  crashes: PositiveCount,
  affectedHosts: PositiveCount,
});

const BreakdownRow = Schema.Struct({
  signature: CrashSignature,
  appVersion: AppVersion,
  channel: TelemetryChannel,
  processKind: ProcessKind,
  tag: ErrorTag,
  crashes: PositiveCount,
  affectedHosts: PositiveCount,
});

const FramesRow = Schema.Struct({
  frames: Schema.Array(CrashFrame),
});

export type CrashBreakdown = Omit<typeof BreakdownRow.Type, "signature">;

export interface DailyCrashSummary {
  readonly signature: CrashSignature;
  readonly crashes: number;
  readonly affectedHosts: number;
  readonly breakdowns: ReadonlyArray<CrashBreakdown>;
}

export interface DailyCrashSource {
  readonly summaries: (day: string) => Promise<ReadonlyArray<DailyCrashSummary>>;
  readonly sampleFrames: (
    day: string,
    signature: CrashSignature
  ) => Promise<ReadonlyArray<typeof CrashFrame.Type>>;
}

/** Last complete UTC calendar day (`YYYY-MM-DD`) before `now`. */
export function previousUtcDay(now: number): string {
  return new Date(now - DAY_MS).toISOString().slice(0, 10);
}

/** UTC `[startTime, endTime)` bounds covering one calendar day (`YYYY-MM-DD`). */
export function utcDayWindow(day: string) {
  const startMs = Date.parse(`${day}T00:00:00Z`);

  if (!Number.isFinite(startMs)) throw new Error("Invalid UTC day");

  return {
    startTime: new Date(startMs).toISOString(),
    endTime: new Date(startMs + DAY_MS).toISOString(),
  };
}

/** Aggregate per-signature counts; installation and report IDs never leave Axiom. */
export function dailyCrashCountsApl(dataset: string): string {
  return [
    datasetRef(dataset),
    `| extend signature = tostring(${aplColumn("crashSignature")}), crashReportId = tostring(${aplColumn("reportId")}), host = tostring(${aplColumn("installationId")})`,
    `| where isnotempty(signature) and isnotempty(crashReportId) and isnotempty(host)`,
    `| summarize by signature, crashReportId, host`,
    `| summarize crashes = count() by signature, host`,
    `| summarize crashes = sum(crashes), affectedHosts = count() by signature`,
    `| order by affectedHosts desc, crashes desc`,
    `| limit ${SUMMARY_LIMIT}`,
  ].join("\n");
}

/** Aggregate per-signature version/channel/process/tag counts without any Host identifier. */
export function dailyCrashBreakdownApl(dataset: string): string {
  return [
    datasetRef(dataset),
    `| extend signature = tostring(${aplColumn("crashSignature")}), crashReportId = tostring(${aplColumn("reportId")}), host = tostring(${aplColumn("installationId")}), appVersion = tostring(${aplColumn("appVersion")}), channel = tostring(${aplColumn("channel")}), processKind = tostring(${aplColumn("processKind")}), tag = tostring(${aplColumn("tag")})`,
    `| where isnotempty(signature) and isnotempty(crashReportId) and isnotempty(host) and isnotempty(appVersion)`,
    `| summarize by signature, crashReportId, host, appVersion, channel, processKind, tag`,
    `| summarize crashes = count() by signature, appVersion, channel, processKind, tag, host`,
    `| summarize crashes = sum(crashes), affectedHosts = count() by signature, appVersion, channel, processKind, tag`,
    `| order by signature asc, affectedHosts desc, crashes desc`,
    `| limit ${BREAKDOWN_LIMIT}`,
  ].join("\n");
}

/** Fetch one scrubbed stack sample for a newly opened Crash Signature issue. */
export function sampleCrashFramesApl(dataset: string, signature: CrashSignature): string {
  return [
    datasetRef(dataset),
    `| where tostring(${aplColumn("crashSignature")}) == ${quoteAplString(signature)}`,
    `| project frames = ${aplColumn("frames", "dynamic([])")}`,
    `| limit 1`,
  ].join("\n");
}

/** Reads anonymous daily Crash Signature counts and scrubbed stack samples from Axiom. */
export function createAxiomCrashSource(config: AxiomQueryConfig): DailyCrashSource {
  const summaries = async (day: string): Promise<ReadonlyArray<DailyCrashSummary>> => {
    const window = utcDayWindow(day);

    const [totals, rows] = await Promise.all([
      queryApl(
        config,
        { apl: dailyCrashCountsApl(config.dataset), ...window, rowLimit: SUMMARY_LIMIT },
        SummaryRow
      ),
      queryApl(
        config,
        { apl: dailyCrashBreakdownApl(config.dataset), ...window, rowLimit: BREAKDOWN_LIMIT },
        BreakdownRow
      ),
    ]);

    const bySignature = new Map<CrashSignature, Array<CrashBreakdown>>();

    for (const { signature: raw, ...breakdown } of rows) {
      const signature = CrashSignature.make(raw);
      const list = bySignature.get(signature) ?? [];

      list.push(breakdown);
      bySignature.set(signature, list);
    }

    return totals.map((total) => {
      const signature = CrashSignature.make(total.signature);

      return {
        signature,
        crashes: total.crashes,
        affectedHosts: total.affectedHosts,
        breakdowns: bySignature.get(signature) ?? [],
      };
    });
  };

  const sampleFrames = async (
    day: string,
    signature: CrashSignature
  ): Promise<ReadonlyArray<typeof CrashFrame.Type>> => {
    const window = utcDayWindow(day);

    try {
      const rows = await queryApl(
        config,
        { apl: sampleCrashFramesApl(config.dataset, signature), ...window, rowLimit: 2 },
        FramesRow
      );

      return rows[0]?.frames ?? [];
    } catch {
      return [];
    }
  };

  return { summaries, sampleFrames };
}
