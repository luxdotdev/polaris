/**
 * Records from the Product Telemetry dataset in Axiom, through `@polaris/telemetry/query`'s APL
 * client (ENG-1390). Client Reports and Reports of another origin are filtered out in the query.
 */
import {
  type AxiomQueryConfig,
  emptyHistogram,
  type FixedHistogram,
  HISTOGRAM_SPECS,
  mergeHistograms,
  queryApl,
  SessionStartKind,
} from "@polaris/telemetry";
import { Schema } from "effect";
import { eligibleDays } from "./eligibility";
import type { DayWindow, HostDayEnvironment, HostDayUsage, StatsRecordSource } from "./records";
import { shiftDay } from "./records";
import type { StatsOrigin } from "./types";

const quote = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** Hours are `YYYY-MM-DDTHH:00:00Z`, so string bounds select whole UTC days. */
const hoursOf = (window: DayWindow) =>
  `hour >= ${quote(`${window.first}T00:00:00Z`)} and hour < ${quote(`${shiftDay(window.last, 1)}T00:00:00Z`)}`;

/** Daemon Reports of `origin`; the public page counts only `live` (ADR 0142). */
const daemonsOf = (origin: StatsOrigin) =>
  origin === "both"
    ? `processKind == "daemon"`
    : `processKind == "daemon" and origin == ${quote(origin)}`;

export const usageApl = (
  dataset: string,
  window: DayWindow,
  origin: StatsOrigin = "live"
): string =>
  [
    `[${quote(dataset)}]`,
    `| where kind == "hourly" and ${daemonsOf(origin)} and ${hoursOf(window)}`,
    `| mv-expand usage`,
    `| extend day = substring(hour, 0, 10)`,
    `| summarize turns = sum(tolong(usage.turns)), inputTokens = sum(tolong(usage.inputTokens)), outputTokens = sum(tolong(usage.outputTokens)), cacheReadTokens = sum(tolong(usage.cacheReadTokens)), cacheWriteTokens = sum(tolong(usage.cacheWriteTokens)), tokensPerSec = make_list(usage.tokensPerSec.counts), ttftMs = make_list(usage.ttftMs.counts) by day, host = tostring(installationId), model = tostring(usage.model), harness = tostring(usage.harness), sessionStart = tostring(usage.sessionStart)`,
  ].join("\n");

export const environmentApl = (
  dataset: string,
  window: DayWindow,
  origin: StatsOrigin = "live"
): string =>
  [
    `[${quote(dataset)}]`,
    `| where ${daemonsOf(origin)} and ${hoursOf({ ...window, last: shiftDay(window.last, 1) })}`,
    `| extend day = substring(hour, 0, 10), receivedDay = tostring(column_ifexists("receivedDay", "")), registrationDay = tostring(column_ifexists("registrationDay", ""))`,
    `| summarize receivedDays = make_set(receivedDay) by day, host = tostring(installationId), os = tostring(environment.os), performanceClass = tostring(environment.performanceClass), registrationDay`,
  ].join("\n");

const Counts = Schema.Array(Schema.Array(Schema.Number));

const UsageRow = Schema.Struct({
  day: Schema.String,
  host: Schema.String,
  model: Schema.String,
  harness: Schema.String,
  sessionStart: SessionStartKind,
  turns: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cacheReadTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  tokensPerSec: Schema.NullOr(Counts),
  ttftMs: Schema.NullOr(Counts),
});

const EnvironmentRow = Schema.Struct({
  day: Schema.String,
  host: Schema.String,
  os: Schema.String,
  performanceClass: Schema.String,
  registrationDay: Schema.NullOr(Schema.String),
  receivedDays: Schema.NullOr(Schema.Array(Schema.NullOr(Schema.String))),
});

const merged = (
  lists: ReadonlyArray<ReadonlyArray<number>> | null,
  bounds: ReadonlyArray<number>
) =>
  (lists ?? [])
    .filter((counts) => counts.length === bounds.length + 1)
    .reduce<FixedHistogram>(
      (acc, counts) => mergeHistograms(acc, { counts }),
      emptyHistogram(bounds)
    );

const toUsage = (row: typeof UsageRow.Type): HostDayUsage => ({
  ...row,
  tokensPerSec: merged(row.tokensPerSec, HISTOGRAM_SPECS.tokensPerSec.bounds),
  ttftMs: merged(row.ttftMs, HISTOGRAM_SPECS.ttftMs.bounds),
});

/** Axiom's query window: a day of slack either side for Reports that arrived late. */
const timeRange = (window: DayWindow) => ({
  startTime: `${shiftDay(window.first, -1)}T00:00:00Z`,
  endTime: `${shiftDay(window.last, 2)}T00:00:00Z`,
});

/** The last complete UTC day before `now`. */
export const yesterday = (now: Date): string => shiftDay(now.toISOString().slice(0, 10), -1);

export const axiomRecordSource = (
  config: AxiomQueryConfig,
  origin: StatsOrigin = "live",
  now: () => Date = () => new Date()
): StatsRecordSource => ({
  latestDay: async () => yesterday(now()),
  records: async (window) => {
    const range = timeRange(window);

    const [usage, environment] = await Promise.all([
      queryApl(config, { apl: usageApl(config.dataset, window, origin), ...range }, UsageRow),
      queryApl(
        config,
        { apl: environmentApl(config.dataset, window, origin), ...range },
        EnvironmentRow
      ),
    ]);

    return {
      usage: usage.map(toUsage),
      // Reports up to two hours ahead can supply receipt evidence, but not environment totals yet.
      environment: environment
        .filter(({ day }) => day <= window.last)
        .map(({ day, host, os, performanceClass }): HostDayEnvironment => ({
          day,
          host,
          os,
          performanceClass,
        })),
      eligibleFrom: eligibleDays(environment),
    };
  },
});
