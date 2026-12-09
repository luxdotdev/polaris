/** The privacy floor (ADR 0142): a group used by fewer Hosts shows only as Other. */
import { TELEMETRY_MIN_PUBLIC_HOSTS } from "@polaris/telemetry";
import { OTHER } from "./names";
import type { HostDay } from "./records";
import type { StatsOptions } from "./types";

export const PUBLIC_FLOOR = TELEMETRY_MIN_PUBLIC_HOSTS;

/** What polaris.lux.dev/stats publishes: the floor on every grouping, live Reports only. */
export const PUBLIC_STATS: StatsOptions = { floor: PUBLIC_FLOOR, origin: "live" };

/** Ineligible usage still contributes to totals, but cannot contribute to a named group. */
export const eligibleGroup = ({ ineligible }: HostDay, group: string) =>
  ineligible ? OTHER : group;

/** Distinct Hosts per key. */
export const hostsBy = <T extends { readonly host: string }>(
  rows: Iterable<T>,
  keyOf: (row: T) => string
): Map<string, Set<string>> => {
  const out = new Map<string, Set<string>>();

  for (const row of rows) {
    const key = keyOf(row);
    const hosts = out.get(key) ?? new Set<string>();

    hosts.add(row.host);
    out.set(key, hosts);
  }

  return out;
};

/**
 * A function naming the bucket a group shows as: itself when at least `floor` Hosts used it
 * (counted under `scopeKey`), otherwise Other.
 */
export const floorFold = (
  hosts: ReadonlyMap<string, ReadonlySet<string>>,
  floor: number = PUBLIC_FLOOR
) => {
  return (group: string, scopeKey: string = group): string => {
    if (group === OTHER) return OTHER;

    return (hosts.get(scopeKey)?.size ?? 0) >= floor ? group : OTHER;
  };
};
