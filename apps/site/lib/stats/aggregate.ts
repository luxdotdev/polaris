import type { PriceTable } from "@polaris/client/usage";
import {
  emptyHistogram,
  HISTOGRAM_SPECS,
  histogramQuantile,
  mergeHistograms,
} from "@polaris/telemetry";
import { labOf } from "./labs";
import { modelKey, OTHER } from "./names";
import { type HostDayUsage, shiftDay } from "./records";
import { arrivals } from "./share";
import { spendEstimator } from "./spend";
import { rollupHarnessRanking, rollupMix, rollupModelSpeed } from "./tables";
import type { Headline, HostShare, MixBucket, Range, RangeStats, ShareRow } from "./types";

/** The source sums usage by UTC day, raw Model, Harness, starter and eligibility, without Host IDs. */
export interface AggregateUsage extends Omit<HostDayUsage, "host" | "ineligible"> {
  readonly eligible: boolean;
}

export interface AggregateCount {
  readonly day: string;
  readonly kind:
    | "active"
    | "model"
    | "interactive"
    | "constellations"
    | "lab"
    | "harness"
    | "pair"
    | "preference"
    | "harnessReach"
    | "harnessMix"
    | "os"
    | "performanceClass";
  readonly group: string;
  /** A pair's Harness; its group is the canonical Model. */
  readonly secondary?: string;
  readonly hosts: number;
}

type Kind = AggregateCount["kind"];

type MixKind = "harnessMix" | "os" | "performanceClass";

const countKey = (day: string, kind: Kind, group: string, secondary = "") =>
  `${day}|${kind}|${group}|${secondary}`;

const countIndex = (counts: ReadonlyArray<AggregateCount>, floor: number) => {
  const byKey = new Map(
    counts.map((row) => [countKey(row.day, row.kind, row.group, row.secondary), row.hosts])
  );

  const active = new Map<string, number>();

  for (const row of counts) {
    if (row.kind === "active") active.set(row.day, row.hosts);
  }

  const fold = (day: string, kind: Kind, group: string, secondary?: string) =>
    (byKey.get(countKey(day, kind, group, secondary)) ?? 0) >= floor ? group : OTHER;

  return { active, fold };
};

type Counts = ReturnType<typeof countIndex>;

const add = (map: Map<string, number>, key: string, value: number) =>
  map.set(key, (map.get(key) ?? 0) + value);

const tps = HISTOGRAM_SPECS.tokensPerSec.bounds;

const ttft = HISTOGRAM_SPECS.ttftMs.bounds;

const isConstellation = (row: AggregateUsage) =>
  row.sessionStart === "constellation-worker" || row.sessionStart === "loop-sweep";

const totalsOf = (rows: ReadonlyArray<AggregateUsage>) => {
  let outputTokens = 0;
  let turns = 0;
  let constellationTurns = 0;
  let speed = emptyHistogram(tps);
  let firstToken = emptyHistogram(ttft);

  for (const row of rows) {
    outputTokens += row.outputTokens;
    turns += row.turns;

    if (isConstellation(row)) constellationTurns += row.turns;
    speed = mergeHistograms(speed, row.tokensPerSec);
    firstToken = mergeHistograms(firstToken, row.ttftMs);
  }

  return {
    outputTokens,
    turns,
    medianTokensPerSec: histogramQuantile(speed, tps, 0.5),
    medianTtftMs: histogramQuantile(firstToken, ttft, 0.5),
    constellationTurnShare: turns === 0 ? 0 : constellationTurns / turns,
  };
};

const headlineOf = (
  current: ReadonlyArray<AggregateUsage>,
  previous: ReadonlyArray<AggregateUsage>,
  activeHosts: number,
  previousActiveHosts: number
): Headline => {
  const { outputTokens, turns, medianTokensPerSec } = totalsOf(previous);

  return {
    ...totalsOf(current),
    activeHosts,
    previous: { outputTokens, turns, medianTokensPerSec, activeHosts: previousActiveHosts },
  };
};

interface Usage extends AggregateUsage {
  readonly key: string;
  readonly lab: string;
  readonly spend: number | null;
}

const usageGroup = (counts: Counts, row: Usage, kind: Kind, label: string, secondary?: string) =>
  row.eligible ? counts.fold(row.day, kind, label, secondary) : OTHER;

const sharesOf = (
  rows: ReadonlyArray<Usage>,
  counts: Counts,
  kind: Kind
): ReadonlyArray<ShareRow> => {
  type MutableShare = { -readonly [K in keyof ShareRow]: ShareRow[K] };

  const sums = new Map<string, MutableShare>();

  for (const row of rows) {
    const group = usageGroup(counts, row, kind, kind === "lab" ? row.lab : row.key);
    const key = `${row.day}|${group}`;
    const entry = sums.get(key) ?? { day: row.day, group, outputTokens: 0, turns: 0, spendUsd: 0 };

    entry.outputTokens += row.outputTokens;
    entry.turns += row.turns;
    entry.spendUsd += row.spend ?? 0;
    sums.set(key, entry);
  }

  return [...sums.values()].sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      b.outputTokens - a.outputTokens ||
      a.group.localeCompare(b.group)
  );
};

const dailyHostShares = (
  rows: ReadonlyArray<AggregateCount>,
  counts: Counts,
  range: Range,
  kind: "model" | "preference" | "harnessReach"
): ReadonlyArray<HostShare> => {
  const sums = new Map<string, number>();

  for (const row of rows) {
    if (row.kind !== kind || row.hosts === 0) continue;
    const active = counts.active.get(row.day) ?? 0;

    if (active === 0) continue;
    // Preference uses the Model's floor, not a new floor on how many Hosts prefer it.
    const group = kind === "harnessReach" ? row.group : counts.fold(row.day, "model", row.group);

    if (kind !== "model" || group !== OTHER) add(sums, group, row.hosts / active);
  }

  return [...sums]
    .map(([group, total]) => ({ group, share: total / range }))
    .sort((a, b) => b.share - a.share || a.group.localeCompare(b.group));
};

const mixOf = (
  rows: ReadonlyArray<AggregateCount>,
  counts: Counts,
  kind: MixKind
): ReadonlyArray<MixBucket> => {
  const sums = new Map<string, number>();

  for (const row of rows) {
    if (row.kind !== kind || row.hosts === 0) continue;
    add(sums, counts.fold(row.day, kind, row.group), row.hosts);
  }

  return rollupMix(sums);
};

const tablesOf = (rows: ReadonlyArray<Usage>, counts: Counts, reach: ReadonlyArray<HostShare>) => {
  const namedModel = (row: Usage) => usageGroup(counts, row, "model", row.key);
  const namedHarness = (row: Usage) => usageGroup(counts, row, "harness", row.harness);
  const pairModel = (row: Usage) => usageGroup(counts, row, "pair", row.key, row.harness);
  const reachByHarness = new Map(reach.map(({ group, share }) => [group, share]));

  return {
    speed: rollupModelSpeed(
      rows,
      (row) => row.spend,
      namedModel,
      (row) => (pairModel(row) === OTHER ? OTHER : row.harness)
    ),
    harnesses: rollupHarnessRanking(rows, reachByHarness, namedHarness, pairModel),
  };
};

/** Builds a range from source aggregates; raw usage below a daily floor contributes only to Other. */
export function aggregateRange(
  range: Range,
  through: string,
  usageRows: ReadonlyArray<AggregateUsage>,
  countRows: ReadonlyArray<AggregateCount>,
  activeHosts: number,
  previousActiveHosts: number,
  table: PriceTable,
  floor: number
): RangeStats {
  const first = shiftDay(through, 1 - range);
  const previousFirst = shiftDay(first, -range);
  const inRange = (row: { readonly day: string }) => row.day >= first && row.day <= through;
  const relevantCounts = countRows.filter(inRange);
  const counts = countIndex(relevantCounts, floor);
  const price = spendEstimator(table);
  const window = { first, last: through };
  const current: Array<Usage> = [];
  const previous: Array<AggregateUsage> = [];

  for (const row of usageRows) {
    if (inRange(row)) {
      current.push({
        ...row,
        key: modelKey(row.model),
        lab: labOf(row.model) ?? OTHER,
        spend: price(row),
      });
    } else if (row.day >= previousFirst && row.day < first) {
      previous.push(row);
    }
  }

  const modelShare = {
    all: sharesOf(current, counts, "model"),
    interactive: sharesOf(
      current.filter((row) => row.sessionStart === "interactive"),
      counts,
      "interactive"
    ),
    constellations: sharesOf(current.filter(isConstellation), counts, "constellations"),
  };

  return {
    range,
    first,
    last: through,
    headline: headlineOf(current, previous, activeHosts, previousActiveHosts),
    modelShare,
    arrivals: {
      all: arrivals(modelShare.all, window),
      interactive: arrivals(modelShare.interactive, window),
      constellations: arrivals(modelShare.constellations, window),
    },
    reach: dailyHostShares(relevantCounts, counts, range, "model"),
    preference: dailyHostShares(relevantCounts, counts, range, "preference"),
    ...tablesOf(current, counts, dailyHostShares(relevantCounts, counts, range, "harnessReach")),
    mix: {
      harness: mixOf(relevantCounts, counts, "harnessMix"),
      os: mixOf(relevantCounts, counts, "os"),
      performanceClass: mixOf(relevantCounts, counts, "performanceClass"),
    },
    labShare: sharesOf(current, counts, "lab"),
  };
}
