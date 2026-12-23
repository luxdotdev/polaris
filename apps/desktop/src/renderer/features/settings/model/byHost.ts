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
 * One Host's stored `usage.codexbar` as the Desktop App knows it (`codexBar.ts` keeps one per Host
 * for every mount). A Host runs at most one read or write at a time, so no answer is stale.
 */
export interface CodexBarSetting {
  /** A read has answered, and no write since was lost: until then the switch is disabled. */
  readonly known: boolean;
  /** What the Host last confirmed it stores; null while unset (the switch reads on). */
  readonly confirmed: boolean | null;
  /** The request in flight, if any. */
  readonly op: "read" | "write" | null;
  /** The flip being written, or whose reply was lost; the switch shows it until the Host answers. */
  readonly pending: boolean | null;
  /** A refused write stays until the next flip; a failed read until a read succeeds. */
  readonly error: CodexBarError | null;
}

export const UNREAD: CodexBarSetting = {
  known: false,
  confirmed: null,
  op: null,
  pending: null,
  error: null,
};

/** A read starts only when nothing is in flight; otherwise the answer due covers it. */
export const canRead = (s: CodexBarSetting): boolean => s.op === null;

export const readStarted = (s: CodexBarSetting): CodexBarSetting =>
  canRead(s) ? { ...s, op: "read" } : s;

export const readSettled = (
  s: CodexBarSetting,
  answer: { readonly ok: true; readonly value: boolean | null } | { readonly ok: false }
): CodexBarSetting => {
  if (!answer.ok) return { ...s, op: null, error: s.known ? s.error : { kind: "read" } };
  const error = s.error?.kind === "read" ? null : s.error;

  return { op: null, known: true, confirmed: answer.value, pending: null, error };
};

/** Only a read switch with nothing in flight can flip. */
export const canFlip = (s: CodexBarSetting): boolean => s.known && s.op === null;

export const flipped = (s: CodexBarSetting, enabled: boolean): CodexBarSetting =>
  canFlip(s) ? { ...s, op: "write", pending: enabled, error: null } : s;

/** The Host confirms the flip, or refuses it and the switch shows what it still stores. */
export const writeSettled = (
  s: CodexBarSetting,
  answer: { readonly ok: true } | { readonly ok: false; readonly message: string }
): CodexBarSetting =>
  answer.ok
    ? { ...s, op: null, confirmed: s.pending, pending: null }
    : { ...s, op: null, pending: null, error: { kind: "write", message: answer.message } };

/** The write's reply was lost, so the Host may hold either value: only a read can tell. */
export const writeLost = (s: CodexBarSetting): CodexBarSetting => ({
  ...s,
  op: null,
  known: false,
});

/** The value the switch shows: a pending flip, else what the Host confirmed. */
export const shownValue = (s: CodexBarSetting): boolean | null => s.pending ?? s.confirmed;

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
    const s = settings[h.key] ?? UNREAD;

    return [
      {
        key: h.key,
        checked: codexBarEnabled(true, shownValue(s)),
        disabled: !canFlip(s),
        error: s.error,
      },
    ];
  });
