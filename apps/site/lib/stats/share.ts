/** Daily totals per group (Model or lab), each group past the floor on that day (ENG-1390). */
import { eligibleGroup, floorFold, hostsBy, PUBLIC_FLOOR } from "./floor";
import { labOf } from "./labs";
import { MODEL_ARRIVAL_DAYS } from "./model-arrivals";
import { modelKey, OTHER } from "./names";
import type { DayWindow, HostDay, HostDayUsage } from "./records";
import type { Arrival, Scope, ShareRow } from "./types";

/** Labels a row using only its UTC day's distinct eligible Hosts in the group. */
export const dailyGroupOf = <T extends HostDay>(
  rows: ReadonlyArray<T>,
  groupOf: (row: T) => string,
  floor: number = PUBLIC_FLOOR
): ((row: T) => string) => {
  const eligible = (row: T) => eligibleGroup(row, groupOf(row));
  const keyOf = (row: T, group: string) => `${row.day}|${group}`;

  const fold = floorFold(
    hostsBy(rows, (row) => keyOf(row, eligible(row))),
    floor
  );

  return (row) => {
    const group = eligible(row);

    return fold(group, keyOf(row, group));
  };
};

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
  const dailyGroup = dailyGroupOf(rows, groupOf, floor);
  const acc = new Map<string, MutableShare>();

  for (const row of rows) {
    const group = dailyGroup(row);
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

/** Release dates in this window, restricted to the scope's already-published Model series. */
export const arrivals = (
  rows: ReadonlyArray<ShareRow>,
  { first, last }: DayWindow
): ReadonlyArray<Arrival> => {
  const groups = new Set<string>();

  for (const row of rows) {
    if (row.day >= first && row.day <= last) groups.add(row.group);
  }

  return Object.entries(MODEL_ARRIVAL_DAYS)
    .flatMap(([group, day]) =>
      groups.has(group) && day >= first && day <= last ? [{ group, day }] : []
    )
    .sort((a, b) => a.day.localeCompare(b.day) || a.group.localeCompare(b.group));
};
