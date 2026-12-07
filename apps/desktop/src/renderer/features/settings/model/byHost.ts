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

/**
 * One Host's stored `usage.codexbar` as the page knows it. Reads and writes for a Host run one at
 * a time, in order (`useUsage.ts`), so every answer here is the newest.
 */
export interface CodexBarSetting {
  /** The switch waits on the first read; a failed first read keeps it disabled. */
  readonly read: "pending" | "done" | "failed";
  /** What the Host last confirmed it stores; null while unset (the switch reads on). */
  readonly confirmed: boolean | null;
  /** What the switch shows: `confirmed`, or the user's flip while its write is in flight. */
  readonly shown: boolean | null;
  /** A write is in flight: the switch waits for it. */
  readonly busy: boolean;
  readonly error: CodexBarError | null;
}

export const PENDING: CodexBarSetting = {
  read: "pending",
  confirmed: null,
  shown: null,
  busy: false,
  error: null,
};

/** A read's answer; while a flip waits behind it, the switch keeps showing the flip. */
export const readSettled = (
  s: CodexBarSetting,
  answer: { readonly ok: true; readonly value: boolean | null } | { readonly ok: false }
): CodexBarSetting => {
  if (!answer.ok) return s.read === "done" ? s : { ...s, read: "failed", error: { kind: "read" } };

  return {
    ...s,
    read: "done",
    confirmed: answer.value,
    shown: s.busy ? s.shown : answer.value,
    error: s.busy ? s.error : null,
  };
};

/** Only a read switch with no write in flight can flip. */
export const canFlip = (s: CodexBarSetting): boolean => s.read === "done" && !s.busy;

export const flipped = (s: CodexBarSetting, enabled: boolean): CodexBarSetting =>
  canFlip(s) ? { ...s, shown: enabled, busy: true, error: null } : s;

/** A write's answer: the Host confirms the flip, or refuses it and the switch shows what it still stores. */
export const writeSettled = (
  s: CodexBarSetting,
  answer: { readonly ok: true } | { readonly ok: false; readonly message: string }
): CodexBarSetting =>
  answer.ok
    ? { ...s, busy: false, confirmed: s.shown }
    : {
        ...s,
        busy: false,
        shown: s.confirmed,
        error: { kind: "write", message: answer.message },
      };

/** One Host's "Read limits from CodexBar" switch. */
export interface CodexBarSwitch {
  readonly key: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly error: CodexBarError | null;
}

/**
 * Only Hosts where CodexBar is found get the switch, disabled until its first read settles
 * and while a write is in flight.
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
        checked: codexBarEnabled(true, s.shown),
        disabled: !canFlip(s),
        error: s.error,
      },
    ];
  });
