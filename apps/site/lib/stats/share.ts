/** Daily totals per group (Model or lab), each group past the floor on that day (ENG-1390). */
import { eligibleGroup, floorFold, hostsBy, PUBLIC_FLOOR } from "./floor";
import { labOf } from "./labs";
import { modelKey, OTHER } from "./names";
import type { HostDayUsage } from "./records";
import type { Arrival, Scope, ShareRow } from "./types";

export type SpendOf = (row: HostDayUsage) => number | null;

type MutableShare = { -readonly [K in keyof ShareRow]: ShareRow[K] };

const CONSTELLATION_STARTS: ReadonlySet<string> = new Set(["constellation-worker", "loop-sweep"]);

/** Whether a usage row belongs to a Model share scope. */
export const inScope = (scope: Scope, row: HostDayUsage): boolean => {
  if (scope === "all") return true;

  if (scope === "interactive") return row.sessionStart === "interactive";

  return CONSTELLATION_STARTS.has(row.sessionStart);
};

/** Each day's totals per group; a group with fewer Hosts than the floor that day joins Other. */
export const dailyShare = (
  rows: ReadonlyArray<HostDayUsage>,
  groupOf: (row: HostDayUsage) => string,
  spendOf: SpendOf,
  floor: number = PUBLIC_FLOOR
): ReadonlyArray<ShareRow> => {
  const fold = floorFold(
    hostsBy(rows, (row) => `${row.day}|${groupOf(row)}`),
    floor
  );

  const acc = new Map<string, MutableShare>();

  for (const row of rows) {
    const raw = groupOf(row);
    const group = fold(raw, `${row.day}|${raw}`);
    const key = `${row.day}|${group}`;
    const share = acc.get(key) ?? { day: row.day, group, outputTokens: 0, turns: 0, spendUsd: 0 };

    share.outputTokens += row.outputTokens;
    share.turns += row.turns;
    share.spendUsd += spendOf(row) ?? 0;
    acc.set(key, share);
  }

  return [...acc.values()].sort(
    (a, b) => a.day.localeCompare(b.day) || b.outputTokens - a.outputTokens
  );
};

export const modelGroup = (row: HostDayUsage): string => eligibleGroup(row, modelKey(row.model));

export const labGroup = (row: HostDayUsage): string =>
  eligibleGroup(row, labOf(row.model) ?? OTHER);

export const harnessGroup = (row: HostDayUsage): string => eligibleGroup(row, row.harness);

/** Models that show on a later day of the range but not on its first. */
export const arrivals = (
  rows: ReadonlyArray<ShareRow>,
  firstDay: string
): ReadonlyArray<Arrival> => {
  const present = new Set(rows.flatMap((row) => (row.day === firstDay ? [row.group] : [])));
  const firstSeen = new Map<string, string>();

  for (const row of rows) {
    if (row.group === OTHER || present.has(row.group)) continue;
    const seen = firstSeen.get(row.group);

    if (seen === undefined || row.day < seen) firstSeen.set(row.group, row.day);
  }

  return [...firstSeen]
    .map(([group, day]) => ({ day, group }))
    .sort((a, b) => a.day.localeCompare(b.day));
};
