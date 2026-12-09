/** The range-wide tables: headline, speed and spend, mixes and the Harness ranking (ENG-1390). */
import {
  emptyHistogram,
  type FixedHistogram,
  HISTOGRAM_SPECS,
  histogramQuantile,
  mergeHistograms,
} from "@polaris/telemetry";
import { PUBLIC_FLOOR } from "./floor";
import { OTHER } from "./names";
import type { HostDay, HostDayUsage, StatsRecords } from "./records";
import { averageReach } from "./reach";
import { dailyGroupOf, harnessGroup, inScope, modelGroup, type SpendOf } from "./share";
import type { HarnessRank, Headline, Mix, MixBucket, ModelSpeed } from "./types";

const TPS = HISTOGRAM_SPECS.tokensPerSec.bounds;

const TTFT = HISTOGRAM_SPECS.ttftMs.bounds;

type UsageMeasures = Pick<HostDayUsage, "outputTokens" | "turns" | "tokensPerSec" | "ttftMs">;

type GroupOf<T> = (row: T) => string;

const compareGroups = (a: string, b: string, byValue: number) =>
  Number(a === OTHER) - Number(b === OTHER) || byValue || a.localeCompare(b);

const median = (histogram: FixedHistogram, bounds: ReadonlyArray<number>): number | null =>
  histogramQuantile(histogram, bounds, 0.5);

const mergeAll = <T>(
  rows: ReadonlyArray<T>,
  pick: (row: T) => FixedHistogram,
  bounds: ReadonlyArray<number>
): FixedHistogram =>
  rows.reduce((acc, row) => mergeHistograms(acc, pick(row)), emptyHistogram(bounds));

const sum = <T>(rows: ReadonlyArray<T>, pick: (row: T) => number) =>
  rows.reduce((total, row) => total + pick(row), 0);

const totals = (records: StatsRecords) => ({
  outputTokens: sum(records.usage, (row) => row.outputTokens),
  turns: sum(records.usage, (row) => row.turns),
  activeHosts: new Set(records.environment.filter((row) => !row.ineligible).map((row) => row.host))
    .size,
  medianTokensPerSec: median(
    mergeAll(records.usage, (row) => row.tokensPerSec, TPS),
    TPS
  ),
});

export const headline = (current: StatsRecords, previous: StatsRecords): Headline => {
  const now = totals(current);

  const constellationTurns = sum(
    current.usage.filter((row) => inScope("constellations", row)),
    (row) => row.turns
  );

  return {
    ...now,
    medianTtftMs: median(
      mergeAll(current.usage, (row) => row.ttftMs, TTFT),
      TTFT
    ),
    constellationTurnShare: now.turns === 0 ? 0 : constellationTurns / now.turns,
    previous: totals(previous),
  };
};

const groupRows = <T>(rows: ReadonlyArray<T>, keyOf: GroupOf<T>): Map<string, Array<T>> => {
  const out = new Map<string, Array<T>>();

  for (const row of rows) {
    const key = keyOf(row);
    const list = out.get(key) ?? [];

    list.push(row);
    out.set(key, list);
  }

  return out;
};

const topBy = <T extends { readonly outputTokens: number }>(
  rows: ReadonlyArray<T>,
  keyOf: GroupOf<T>
) =>
  [...groupRows(rows, keyOf)]
    .map(([key, list]) => [key, sum(list, (row) => row.outputTokens)] as const)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;

const topNamed = <T extends Pick<UsageMeasures, "outputTokens">>(
  rows: ReadonlyArray<T>,
  keyOf: GroupOf<T>
) =>
  topBy(
    rows.filter((row) => keyOf(row) !== OTHER),
    keyOf
  );

const speedRow = <T extends UsageMeasures>(
  group: string,
  rows: ReadonlyArray<T>,
  spendOf: (row: T) => number | null,
  pairHarnessOf: GroupOf<T>
): ModelSpeed => {
  const spends = rows.map(spendOf);

  return {
    group,
    harness: group === OTHER ? OTHER : (topNamed(rows, pairHarnessOf) ?? OTHER),
    tokensPerSec: median(
      mergeAll(rows, (row) => row.tokensPerSec, TPS),
      TPS
    ),
    ttftMs: median(
      mergeAll(rows, (row) => row.ttftMs, TTFT),
      TTFT
    ),
    turns: sum(rows, (row) => row.turns),
    outputTokens: sum(rows, (row) => row.outputTokens),
    spendUsd: spends.every((spend) => spend === null)
      ? null
      : spends.reduce<number>((total, spend) => total + (spend ?? 0), 0),
  };
};

/** The named pair must clear the floor on the same day as its two marginals. */
const pairGroup = (row: HostDayUsage) => {
  const model = modelGroup(row);
  const harness = harnessGroup(row);

  return model === OTHER || harness === OTHER ? OTHER : `${model}|${harness}`;
};

/** Speed and spend rolled up from already daily-labeled Model and Model × Harness usage. */
export const rollupModelSpeed = <T extends UsageMeasures>(
  rows: ReadonlyArray<T>,
  spendOf: (row: T) => number | null,
  modelOf: GroupOf<T>,
  pairHarnessOf: GroupOf<T>
): ReadonlyArray<ModelSpeed> =>
  [...groupRows(rows, modelOf)]
    .map(([group, list]) => speedRow(group, list, spendOf, pairHarnessOf))
    .sort((a, b) => compareGroups(a.group, b.group, b.outputTokens - a.outputTokens));

export const modelSpeed = (
  rows: ReadonlyArray<HostDayUsage>,
  spendOf: SpendOf,
  floor: number = PUBLIC_FLOOR
): ReadonlyArray<ModelSpeed> => {
  const modelOf = dailyGroupOf(rows, modelGroup, floor);
  const pairOf = dailyGroupOf(rows, pairGroup, floor);

  return rollupModelSpeed(rows, spendOf, modelOf, (row) =>
    pairOf(row) === OTHER ? OTHER : harnessGroup(row)
  );
};

/** The mix of Host-days by their daily-labeled bucket, weighted by the total Host-days. */
export const rollupMix = (counts: ReadonlyMap<string, number>): ReadonlyArray<MixBucket> => {
  const total = [...counts.values()].reduce((acc, count) => acc + count, 0);

  if (total === 0) return [];

  return [...counts]
    .map(([bucket, count]) => ({ bucket, share: count / total }))
    .sort((a, b) => compareGroups(a.bucket, b.bucket, b.share - a.share));
};

const hostShares = <T extends HostDay>(
  rows: ReadonlyArray<T>,
  bucketOf: GroupOf<T>,
  floor: number
): ReadonlyArray<MixBucket> => {
  const dailyBucket = dailyGroupOf(rows, bucketOf, floor);
  const counts = new Map<string, number>();

  for (const row of rows) {
    const bucket = dailyBucket(row);

    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }

  return rollupMix(counts);
};

const primaryHarnesses = (rows: ReadonlyArray<HostDayUsage>) =>
  [...groupRows(rows, ({ day, host }) => `${day}|${host}`).values()].flatMap((list) => {
    const first = list[0];

    return first === undefined ? [] : [{ ...first, bucket: topBy(list, harnessGroup) ?? OTHER }];
  });

export const mix = (records: StatsRecords, floor: number = PUBLIC_FLOOR): Mix => ({
  harness: hostShares(primaryHarnesses(records.usage), (row) => row.bucket, floor),
  os: hostShares(records.environment, (row) => row.os, floor),
  performanceClass: hostShares(records.environment, (row) => row.performanceClass, floor),
});

/** Rank daily-labeled Harness usage; only named pairs contribute to the top Model. */
export const rollupHarnessRanking = <T extends Pick<UsageMeasures, "outputTokens" | "turns">>(
  rows: ReadonlyArray<T>,
  reach: ReadonlyMap<string, number>,
  harnessOf: GroupOf<T>,
  pairModelOf: GroupOf<T>
): ReadonlyArray<HarnessRank> =>
  [...groupRows(rows, harnessOf)]
    .map(([harness, list]) => ({
      harness,
      topModel: harness === OTHER ? null : topNamed(list, pairModelOf),
      outputTokens: sum(list, (row) => row.outputTokens),
      turns: sum(list, (row) => row.turns),
      reach: reach.get(harness) ?? 0,
    }))
    .sort((a, b) => compareGroups(a.harness, b.harness, b.outputTokens - a.outputTokens));

export const harnessRanking = (
  rows: ReadonlyArray<HostDayUsage>,
  days: number,
  floor: number = PUBLIC_FLOOR
): ReadonlyArray<HarnessRank> => {
  const harnessOf = dailyGroupOf(rows, harnessGroup, floor);
  const pairOf = dailyGroupOf(rows, pairGroup, floor);

  const reach = new Map(
    averageReach(rows, days, harnessGroup, floor).map(({ group, share }) => [group, share])
  );

  return rollupHarnessRanking(rows, reach, harnessOf, (row) =>
    pairOf(row) === OTHER ? OTHER : modelGroup(row)
  );
};
