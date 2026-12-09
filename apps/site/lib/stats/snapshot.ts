/** Builds everything /stats publishes, for every range, from one record source (ENG-1390). */
import type { PriceTable } from "@polaris/client/usage";
import { PUBLIC_STATS } from "./floor";
import { labOf } from "./labs";
import { modelName, OTHER } from "./names";
import {
  daysOf,
  type DayWindow,
  type HostDay,
  shiftDay,
  type StatsSource,
  type StatsRecords,
} from "./records";
import { averagePreference, averageReach, namedOnly } from "./reach";
import { arrivals, dailyShare, inScope, labGroup, modelGroup } from "./share";
import { spendEstimator } from "./spend";
import { harnessRanking, headline, mix, modelSpeed } from "./tables";
import {
  type ModelInfo,
  RANGES,
  type Range,
  type RangeStats,
  type Scope,
  type StatsOptions,
  type StatsSnapshot,
} from "./types";

const windowOf = (through: string, range: Range): DayWindow => ({
  first: shiftDay(through, 1 - range),
  last: through,
});

const slice = (records: StatsRecords, window: DayWindow): StatsRecords => {
  const keep = (row: { readonly day: string }) => row.day >= window.first && row.day <= window.last;

  return { usage: records.usage.filter(keep), environment: records.environment.filter(keep) };
};

const rangeStats = (
  range: Range,
  window: DayWindow,
  current: StatsRecords,
  previous: StatsRecords,
  table: PriceTable,
  floor: number
): RangeStats => {
  const spendOf = spendEstimator(table);
  const days = daysOf(window).length;

  const scoped = (scope: Scope) =>
    dailyShare(
      current.usage.filter((row) => inScope(scope, row)),
      modelGroup,
      spendOf,
      floor
    );

  const modelShare = {
    all: scoped("all"),
    interactive: scoped("interactive"),
    constellations: scoped("constellations"),
  };

  return {
    range,
    first: window.first,
    last: window.last,
    headline: headline(current, previous),
    modelShare,
    arrivals: {
      all: arrivals(modelShare.all, window),
      interactive: arrivals(modelShare.interactive, window),
      constellations: arrivals(modelShare.constellations, window),
    },
    reach: namedOnly(averageReach(current.usage, days, modelGroup, floor)),
    preference: averagePreference(current.usage, days, modelGroup, floor),
    speed: modelSpeed(current.usage, spendOf, floor),
    mix: mix(current, floor),
    labShare: dailyShare(current.usage, labGroup, spendOf, floor),
    harnesses: harnessRanking(current.usage, days, floor),
  };
};

export const modelsOf = (ranges: ReadonlyArray<RangeStats>): Record<string, ModelInfo> => {
  const keys = new Set<string>();

  for (const stats of ranges) {
    for (const row of stats.modelShare.all) keys.add(row.group);

    for (const row of stats.speed) keys.add(row.group);
  }

  keys.delete(OTHER);

  return Object.fromEntries(
    [...keys].sort().map((key) => [key, { name: modelName(key), lab: labOf(key) ?? OTHER }])
  );
};

/**
 * Loads twice the longest range (for "was …" comparisons) once and computes every range from it.
 * `source` must already hold only Reports of `options.origin`.
 */
export const buildSnapshot = async (
  source: StatsSource,
  table: PriceTable,
  options: StatsOptions = PUBLIC_STATS,
  now: Date = new Date()
): Promise<StatsSnapshot> => {
  if ("snapshot" in source) return source.snapshot(table, options, now);

  const through = await source.latestDay();
  const longest = Math.max(...RANGES);
  const all = await source.records({ first: shiftDay(through, 1 - 2 * longest), last: through });

  const isEligible = ({ host, day }: HostDay) => {
    const start = all.eligibleFrom?.get(host);

    return start !== undefined && day >= start;
  };

  const mark = <T extends HostDay>(row: T): T =>
    isEligible(row) ? row : { ...row, ineligible: true };

  const grouped =
    options.floor === 0
      ? all
      : { usage: all.usage.map(mark), environment: all.environment.map(mark) };

  const statsFor = (range: Range) => {
    const window = windowOf(through, range);
    const before = { first: shiftDay(window.first, -range), last: shiftDay(window.first, -1) };

    return rangeStats(
      range,
      window,
      slice(grouped, window),
      slice(grouped, before),
      table,
      options.floor
    );
  };

  const ranges = { "7": statsFor(7), "30": statsFor(30), "90": statsFor(90) };

  return {
    sample: false,
    generatedAt: now.toISOString(),
    through,
    floor: options.floor,
    origin: options.origin,
    latestDayHosts: new Set(
      all.environment.filter((row) => row.day === through && isEligible(row)).map((row) => row.host)
    ).size,
    pricesFetchedAt: table.fetchedAt,
    models: modelsOf(Object.values(ranges)),
    ranges,
  };
};
