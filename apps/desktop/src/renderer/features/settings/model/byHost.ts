/**
 * Usage per Host (ENG-1206): narrowing the page to one Host that reports Usage, and the By host
 * breakdown of tokens and cost over the range. "All hosts" is every Host's buckets and limits together.
 */
import type { Limit } from "./planLimits.ts";
import {
  type Bucket,
  type Cost,
  type Estimator,
  noEstimate,
  type RangeDays,
  usageSummary,
} from "./usage.ts";

/** One Host's answers: its buckets for the range, its Plan Limits and whether it is still indexing. */
export interface HostUsage {
  readonly key: string;
  readonly buckets: ReadonlyArray<Bucket>;
  readonly limits: ReadonlyArray<Limit>;
  readonly indexing: boolean;
}

export interface UsageScope {
  readonly buckets: ReadonlyArray<Bucket>;
  readonly limits: ReadonlyArray<Limit>;
  /** Hosts counted in the figures. */
  readonly hostCount: number;
  readonly indexing: boolean;
}

/** The chosen Host when it still reports Usage; null (All hosts) otherwise. */
export const chosenHost = (hosts: ReadonlyArray<HostUsage>, key: string | null): string | null =>
  hosts.some((h) => h.key === key) ? key : null;

/** What the page shows for `key`: that Host alone, or every Host when null or gone. */
export const scopeOf = (hosts: ReadonlyArray<HostUsage>, key: string | null): UsageScope => {
  const chosen = chosenHost(hosts, key);
  const shown = chosen === null ? hosts : hosts.filter((h) => h.key === chosen);

  return {
    buckets: shown.flatMap((h) => h.buckets),
    limits: shown.flatMap((h) => h.limits),
    hostCount: shown.length,
    indexing: shown.some((h) => h.indexing),
  };
};

export interface HostSpend {
  readonly key: string;
  readonly tokens: number;
  readonly cost: Cost;
}

/** Each Host's tokens and cost over the range, most tokens first; a Host with none stays, last. */
export const byHost = ({
  hosts,
  days,
  now,
  estimate = noEstimate,
}: {
  readonly hosts: ReadonlyArray<HostUsage>;
  readonly days: RangeDays;
  readonly now: number;
  readonly estimate?: Estimator;
}): ReadonlyArray<HostSpend> =>
  hosts
    .map((h) => {
      const { tokens, cost } = usageSummary({ buckets: h.buckets, days, now, estimate });

      return { key: h.key, tokens, cost };
    })
    .sort((a, b) => b.tokens - a.tokens);
