/**
 * Usage per Host (ENG-1206): narrowing the page to one Host that reports Usage, and the By host
 * breakdown of tokens and cost over the range. "All hosts" is every Host's buckets and limits together.
 */
import { codexBarEnabled } from "@polaris/protocol";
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
  /** CodexBar is found on the Host and its Daemon reads Plan Limits from other sources. */
  readonly codexbarFound: boolean;
}

export interface UsageScope {
  readonly buckets: ReadonlyArray<Bucket>;
  readonly limits: ReadonlyArray<Limit>;
  /** The same limits, each Host's apart, for rows that name their Host. */
  readonly limitHosts: ReadonlyArray<Pick<HostUsage, "key" | "limits">>;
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
    limitHosts: shown.map(({ key, limits }) => ({ key, limits })),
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

/** The page words it with the Host's name. */
export type CodexBarError =
  | { readonly kind: "read" }
  | { readonly kind: "write"; readonly message: string };

/** One Host's stored `usage.codexbar` as the page knows it. */
export interface CodexBarSetting {
  /** The switch waits on the first read; a failed read keeps it disabled. */
  readonly read: "pending" | "done" | "failed";
  /** Null while unset: the switch reads on. */
  readonly value: boolean | null;
  readonly error: CodexBarError | null;
  /** How many times the user flipped it: a read or write answer from before a flip is stale. */
  readonly flips: number;
}

export const PENDING: CodexBarSetting = { read: "pending", value: null, error: null, flips: 0 };

/** A read's answer, unless the user flipped the switch since it was asked. */
export const readSettled = (
  s: CodexBarSetting,
  askedAt: number,
  answer: { readonly ok: true; readonly value: boolean | null } | { readonly ok: false }
): CodexBarSetting => {
  if (s.flips !== askedAt) return s;

  return answer.ok
    ? { ...s, read: "done", value: answer.value, error: null }
    : { ...s, read: "failed", error: { kind: "read" } };
};

export const flipped = (s: CodexBarSetting, enabled: boolean): CodexBarSetting => ({
  ...s,
  value: enabled,
  error: null,
  flips: s.flips + 1,
});

/** A refused write puts back the value before it, unless a newer flip replaced it. */
export const writeRefused = (
  s: CodexBarSetting,
  flipsAtWrite: number,
  previous: boolean | null,
  error: CodexBarError
): CodexBarSetting => (s.flips === flipsAtWrite ? { ...s, value: previous, error } : s);

/** One Host's "Read limits from CodexBar" switch. */
export interface CodexBarSwitch {
  readonly key: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly error: CodexBarError | null;
}

/**
 * Only Hosts where CodexBar is found get the switch, disabled until its first read settles.
 * Unset (null) reads on; only false reads off.
 */
export const codexBarSwitches = (
  hosts: ReadonlyArray<HostUsage>,
  settings: Readonly<Record<string, CodexBarSetting>>
): ReadonlyArray<CodexBarSwitch> =>
  hosts.flatMap((h) => {
    if (!h.codexbarFound) return [];
    const s = settings[h.key] ?? PENDING;

    return [
      {
        key: h.key,
        checked: codexBarEnabled(true, s.value),
        disabled: s.read !== "done",
        error: s.error,
      },
    ];
  });
