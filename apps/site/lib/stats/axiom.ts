/** /stats reads only aggregate tables from Axiom (ENG-1390). */
import type { PriceTable } from "@polaris/client/usage";
import { SessionStartKind, TokensPerSecHistogram, TtftHistogram } from "@polaris/telemetry";
import { type AxiomQueryConfig, queryApl } from "@polaris/telemetry/query";
import { Schema } from "effect";
import { type AggregateCount, type AggregateUsage, aggregateRange } from "./aggregate";
import { countQueries, gateApl, rangeHostsApl, ROW_LIMIT, usageApl } from "./axiom-apl";
import { type DayWindow, shiftDay, type StatsSnapshotSource } from "./records";
import { modelsOf } from "./snapshot";
import { RANGES, type StatsOptions, type StatsOrigin, type StatsSnapshot } from "./types";

const Count = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
);

const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

const UsageRow = Schema.Struct({
  day: Day,
  model: Schema.String,
  harness: Schema.String,
  sessionStart: SessionStartKind,
  eligible: Schema.Boolean,
  turns: Count,
  inputTokens: Count,
  outputTokens: Count,
  cacheReadTokens: Count,
  cacheWriteTokens: Count,
  tokensPerSec: TokensPerSecHistogram.fields.counts,
  ttftMs: TtftHistogram.fields.counts,
});

const CountRow = Schema.Struct({
  day: Day,
  metric: Schema.Literals([
    "active",
    "model",
    "interactive",
    "constellations",
    "lab",
    "harness",
    "pair",
    "preference",
    "harnessReach",
    "harnessMix",
    "os",
    "performanceClass",
  ]),
  label: Schema.String,
  secondary: Schema.String,
  hosts: Count,
});

const PeriodRow = Schema.Struct({ label: Schema.String, hosts: Count });

const GateRow = Schema.Struct({ hosts: Count });

const HISTORY_DAYS = 2 * Math.max(...RANGES);

const CHUNK_DAYS = 15;

const toUsage = ({ tokensPerSec, ttftMs, ...row }: typeof UsageRow.Type): AggregateUsage => ({
  ...row,
  tokensPerSec: { counts: tokensPerSec },
  ttftMs: { counts: ttftMs },
});

const toCount = ({ metric, label, ...row }: typeof CountRow.Type): AggregateCount => ({
  ...row,
  kind: metric,
  group: label,
});

/** Keep receipt evidence across chunk boundaries and allow for late Reports. */
const timeRange = (through: string, last: string) => ({
  startTime: `${shiftDay(through, -HISTORY_DAYS)}T00:00:00Z`,
  endTime: `${shiftDay(last, 2)}T00:00:00Z`,
});

/** The last complete UTC day before `now`. */
export const yesterday = (now: Date): string => shiftDay(now.toISOString().slice(0, 10), -1);

export async function axiomActiveHosts(
  config: AxiomQueryConfig,
  day: string,
  origin: StatsOrigin
): Promise<number> {
  const apl = gateApl(config.dataset, day, origin);
  const rows = await queryApl(config, { apl, rowLimit: 2, ...timeRange(day, day) }, GateRow);

  return rows[0]?.hosts ?? 0;
}

const chunksOf = ({ first, last }: DayWindow): ReadonlyArray<DayWindow> => {
  const chunks: Array<DayWindow> = [];

  for (let day = first; day <= last; day = shiftDay(day, CHUNK_DAYS)) {
    const end = shiftDay(day, CHUNK_DAYS - 1);

    chunks.push({ first: day, last: end < last ? end : last });
  }

  return chunks.reverse();
};

const countWithin = (window: DayWindow, row: { readonly day: string }) =>
  row.day >= window.first && row.day <= window.last;

const inChunk = <A extends { readonly day: string }>(rows: ReadonlyArray<A>, chunk: DayWindow) => {
  if (rows.some((row) => !countWithin(chunk, row)))
    throw new Error("Axiom returned rows outside the stats window");

  return rows;
};

async function dailyAggregates(config: AxiomQueryConfig, window: DayWindow, options: StatsOptions) {
  const usage: Array<AggregateUsage> = [];
  const counts: Array<AggregateCount> = [];

  for (const chunk of chunksOf(window)) {
    const request = { rowLimit: ROW_LIMIT, ...timeRange(window.last, chunk.last) };

    const [u, c] = await Promise.all([
      queryApl(config, { apl: usageApl(config.dataset, chunk, options), ...request }, UsageRow),
      Promise.all(
        countQueries(config.dataset, chunk, options).map(({ apl }) =>
          queryApl(config, { apl, ...request }, CountRow)
        )
      ),
    ]);

    usage.push(...inChunk(u, chunk).map(toUsage));

    for (const rows of c) counts.push(...inChunk(rows, chunk).map(toCount));
  }

  return { usage, counts };
}

export const axiomSnapshotSource = (config: AxiomQueryConfig): StatsSnapshotSource => ({
  snapshot: async (table: PriceTable, options: StatsOptions, now: Date): Promise<StatsSnapshot> => {
    const through = yesterday(now);
    const window = { first: shiftDay(through, 1 - HISTORY_DAYS), last: through };

    const [daily, periods, latestDayHosts] = await Promise.all([
      dailyAggregates(config, window, options),
      queryApl(
        config,
        { apl: rangeHostsApl(config.dataset, window, options), ...timeRange(through, through) },
        PeriodRow
      ),
      axiomActiveHosts(config, through, options.origin),
    ]);

    const hosts = new Map(periods.map(({ label, hosts }) => [label, hosts]));

    const rangeOf = (range: (typeof RANGES)[number]) =>
      aggregateRange(
        range,
        through,
        daily.usage,
        daily.counts,
        hosts.get(String(range)) ?? 0,
        hosts.get(`prev${range}`) ?? 0,
        table,
        options.floor
      );

    const ranges = { "7": rangeOf(7), "30": rangeOf(30), "90": rangeOf(90) };

    return {
      sample: false,
      generatedAt: now.toISOString(),
      through,
      floor: options.floor,
      origin: options.origin,
      latestDayHosts,
      pricesFetchedAt: table.fetchedAt,
      models: modelsOf(Object.values(ranges)),
      ranges,
    };
  },
});
