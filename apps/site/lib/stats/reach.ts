/**
 * Reach and Preference (CONTEXT.md), per day, then averaged over the range's days (ENG-1390).
 * Active Hosts here are the Hosts that ran any Model that day.
 */
import { floorFold, hostsBy, PUBLIC_FLOOR } from "./floor";
import { OTHER } from "./names";
import type { HostDayUsage } from "./records";
import type { HostShare } from "./types";

type GroupOf = (row: HostDayUsage) => string;

const byDay = (rows: ReadonlyArray<HostDayUsage>): Map<string, Array<HostDayUsage>> => {
  const out = new Map<string, Array<HostDayUsage>>();

  for (const row of rows) {
    const list = out.get(row.day) ?? [];

    list.push(row);
    out.set(row.day, list);
  }

  return out;
};

const add = (acc: Map<string, number>, key: string, value: number) =>
  acc.set(key, (acc.get(key) ?? 0) + value);

const averaged = (sums: Map<string, number>, days: number): ReadonlyArray<HostShare> =>
  [...sums]
    .map(([group, sum]) => ({ group, share: days === 0 ? 0 : sum / days }))
    .sort((a, b) => b.share - a.share);

/** The share of active Hosts that ran each group, per day, averaged over the days in `days`. */
export const averageReach = (
  rows: ReadonlyArray<HostDayUsage>,
  days: number,
  groupOf: GroupOf,
  floor: number = PUBLIC_FLOOR
): ReadonlyArray<HostShare> => {
  const sums = new Map<string, number>();

  for (const dayRows of byDay(rows).values()) {
    const active = new Set(dayRows.map((row) => row.host)).size;
    const hosts = hostsBy(dayRows, groupOf);
    const fold = floorFold(hosts, floor);
    const folded = hostsBy(dayRows, (row) => fold(groupOf(row)));

    for (const [group, set] of folded) add(sums, group, set.size / active);
  }

  return averaged(sums, days);
};

const topGroupPerHost = (rows: ReadonlyArray<HostDayUsage>, groupOf: GroupOf) => {
  const tokens = new Map<string, Map<string, number>>();

  for (const row of rows) {
    const perGroup = tokens.get(row.host) ?? new Map<string, number>();

    add(perGroup, groupOf(row), row.outputTokens);
    tokens.set(row.host, perGroup);
  }

  const top = new Map<string, string>();

  for (const [host, perGroup] of tokens) {
    const [group] = [...perGroup].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [];

    if (group !== undefined) top.set(host, group);
  }

  return top;
};

/**
 * The share of active Hosts whose most-used group that day, by output tokens, is each group,
 * averaged over the days in `days`. A group under the floor that day counts as Other.
 */
export const averagePreference = (
  rows: ReadonlyArray<HostDayUsage>,
  days: number,
  groupOf: GroupOf,
  floor: number = PUBLIC_FLOOR
): ReadonlyArray<HostShare> => {
  const sums = new Map<string, number>();

  for (const dayRows of byDay(rows).values()) {
    const fold = floorFold(hostsBy(dayRows, groupOf), floor);
    const top = topGroupPerHost(dayRows, groupOf);

    for (const group of top.values()) add(sums, fold(group), 1 / top.size);
  }

  return averaged(sums, days);
};

/** Reach without Other: it names no Model. */
export const namedOnly = (shares: ReadonlyArray<HostShare>): ReadonlyArray<HostShare> =>
  shares.filter((share) => share.group !== OTHER);
