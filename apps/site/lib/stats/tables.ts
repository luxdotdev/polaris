/** The range-wide tables: headline, speed and spend, mixes and the Harness ranking (ENG-1390). */
import {
  emptyHistogram,
  type FixedHistogram,
  HISTOGRAM_SPECS,
  histogramQuantile,
  mergeHistograms,
} from "@polaris/telemetry";
import { eligibleGroup, floorFold, hostsBy, PUBLIC_FLOOR } from "./floor";
import { OTHER } from "./names";
import type { HostDayEnvironment, HostDayUsage, StatsRecords } from "./records";
import { averageReach } from "./reach";
import { harnessGroup, inScope, modelGroup, type SpendOf } from "./share";
import type { HarnessRank, Headline, Mix, MixBucket, ModelSpeed } from "./types";

const TPS = HISTOGRAM_SPECS.tokensPerSec.bounds;

const TTFT = HISTOGRAM_SPECS.ttftMs.bounds;

const median = (histogram: FixedHistogram, bounds: ReadonlyArray<number>): number | null =>
  histogramQuantile(histogram, bounds, 0.5);

const mergeAll = (
  rows: ReadonlyArray<HostDayUsage>,
  pick: (row: HostDayUsage) => FixedHistogram,
  bounds: ReadonlyArray<number>
): FixedHistogram =>
  rows.reduce((acc, row) => mergeHistograms(acc, pick(row)), emptyHistogram(bounds));

const sum = (rows: ReadonlyArray<HostDayUsage>, pick: (row: HostDayUsage) => number) =>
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

const groupRows = <K extends string>(
  rows: ReadonlyArray<HostDayUsage>,
  keyOf: (row: HostDayUsage) => K
): Map<K, Array<HostDayUsage>> => {
  const out = new Map<K, Array<HostDayUsage>>();

  for (const row of rows) {
    const key = keyOf(row);
    const list = out.get(key) ?? [];

    list.push(row);
    out.set(key, list);
  }

  return out;
};

const topBy = (rows: ReadonlyArray<HostDayUsage>, keyOf: (row: HostDayUsage) => string) =>
  [...groupRows(rows, keyOf)]
    .map(([key, list]) => [key, sum(list, (row) => row.outputTokens)] as const)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;

const speedRow = (
  group: string,
  rows: ReadonlyArray<HostDayUsage>,
  spendOf: SpendOf,
  harnessOf: (row: HostDayUsage) => string
): ModelSpeed => {
  const spends = rows.map(spendOf);
  const named = rows.filter((row) => harnessOf(row) !== OTHER);

  return {
    group,
    harness: topBy(named, harnessGroup) ?? OTHER,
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

/** Speed and spend per Model over the range; a Model used by fewer Hosts than the floor is Other. */
export const modelSpeed = (
  rows: ReadonlyArray<HostDayUsage>,
  spendOf: SpendOf,
  floor: number = PUBLIC_FLOOR
): ReadonlyArray<ModelSpeed> => {
  const fold = floorFold(hostsBy(rows, modelGroup), floor);
  const pairOf = (row: HostDayUsage) => `${fold(modelGroup(row))}|${harnessGroup(row)}`;
  const pairFold = floorFold(hostsBy(rows, pairOf), floor);
  const harnessOf = (row: HostDayUsage) => pairFold(harnessGroup(row), pairOf(row));
  const groups = groupRows(rows, (row) => fold(modelGroup(row)));

  return [...groups]
    .map(([group, list]) => speedRow(group, list, spendOf, harnessOf))
    .sort(
      (a, b) =>
        Number(a.group === OTHER) - Number(b.group === OTHER) || b.outputTokens - a.outputTokens
    );
};

const hostShares = (
  hostBucket: ReadonlyMap<string, string>,
  floor: number
): ReadonlyArray<MixBucket> => {
  const hosts = new Map<string, Set<string>>();

  for (const [host, bucket] of hostBucket) {
    const set = hosts.get(bucket) ?? new Set<string>();

    set.add(host);
    hosts.set(bucket, set);
  }

  const fold = floorFold(hosts, floor);
  const counts = new Map<string, number>();

  for (const [bucket, set] of hosts)
    counts.set(fold(bucket), (counts.get(fold(bucket)) ?? 0) + set.size);

  return [...counts]
    .map(([bucket, count]) => ({ bucket, share: count / hostBucket.size }))
    .sort((a, b) => Number(a.bucket === OTHER) - Number(b.bucket === OTHER) || b.share - a.share);
};

/** Each Host's latest environment in the range. */
const latestEnvironment = (rows: ReadonlyArray<HostDayEnvironment>) => {
  const latest = new Map<string, HostDayEnvironment>();

  for (const row of rows) {
    const seen = latest.get(row.host);

    if (seen === undefined || row.day > seen.day) latest.set(row.host, row);
  }

  return [...latest.values()];
};

export const mix = (records: StatsRecords, floor: number = PUBLIC_FLOOR): Mix => {
  const primary = new Map<string, string>();

  for (const [host, list] of groupRows(records.usage, (row) => row.host)) {
    primary.set(host, topBy(list, harnessGroup) ?? OTHER);
  }

  const environment = latestEnvironment(records.environment);

  return {
    harness: hostShares(primary, floor),
    os: hostShares(
      new Map(environment.map((row) => [row.host, eligibleGroup(row, row.os)])),
      floor
    ),
    performanceClass: hostShares(
      new Map(environment.map((row) => [row.host, eligibleGroup(row, row.performanceClass)])),
      floor
    ),
  };
};

/** Harnesses by output tokens over the range; one used by fewer Hosts than the floor is Other. */
export const harnessRanking = (
  rows: ReadonlyArray<HostDayUsage>,
  days: number,
  floor: number = PUBLIC_FLOOR
): ReadonlyArray<HarnessRank> => {
  const fold = floorFold(hostsBy(rows, harnessGroup), floor);

  const harnessOf = (row: HostDayUsage) => fold(harnessGroup(row));

  const reach = new Map(
    averageReach(rows, days, harnessOf, floor).map((share) => [share.group, share.share])
  );

  const modelHosts = hostsBy(rows, (row) => `${harnessGroup(row)}|${modelGroup(row)}`);

  return [...groupRows(rows, harnessOf)]
    .map(([harness, list]) => {
      const modelFold = floorFold(modelHosts, floor);

      const named =
        harness === OTHER
          ? []
          : list.filter(
              (row) =>
                modelFold(modelGroup(row), `${harnessGroup(row)}|${modelGroup(row)}`) !== OTHER
            );

      return {
        harness,
        topModel: topBy(named, modelGroup),
        outputTokens: sum(list, (row) => row.outputTokens),
        turns: sum(list, (row) => row.turns),
        reach: reach.get(harness) ?? 0,
      };
    })
    .sort(
      (a, b) =>
        Number(a.harness === OTHER) - Number(b.harness === OTHER) || b.outputTokens - a.outputTokens
    );
};
