/**
 * Plan Limits for Settings → Usage (DESIGN.md, Settings): one row per provider and account
 * with its plan, freshness, and each window as a 40-cell meter of what's left,
 * emptying as it's used. Near a limit the words change, never the colour.
 */
import { harnessEntry, type PlanLimit, planLimitKey } from "@polaris/protocol";
import {
  type Forecast,
  forecast,
  paceCell,
  paceWords,
  runWords,
  sessionWords,
} from "../../harness/model/forecast.ts";
import { leftCells, leftPhrase, limitAge } from "../../harness/model/limits.ts";
import type { Plain } from "../../../../shared/api.ts";
import { knownProviderName, planName } from "./providerNames.ts";

export type Limit = Plain<PlanLimit>;

export const METER_CELLS = 40;

export interface LimitWindow {
  readonly key: string;
  /** "5-hour window", "Weekly", "Weekly · Opus". */
  readonly label: string;
  /** "38% left", "<1% left", or null when the Harness reported only a status. */
  readonly left: string | null;
  /** Cells filled with what's left: 40 unused, 0 at the limit; status-only readings fill by status. */
  readonly filledCells: number;
  /** "Resets in 1h 48m", "Near the limit · resets Thu 09:00", "Limit reached". */
  readonly note: string;
  /** The pace marker's cell and the forecast's words; null when it isn't well-founded. */
  readonly pace: {
    readonly cell: number;
    /** "10% in reserve · Lasts until reset", "12% in deficit · Runs out in 2d 22h". */
    readonly words: string;
    /** "About 2.6 full 5-hour windows left · 23 until reset", weekly only. */
    readonly sessions: string | null;
  } | null;
}

export interface LimitRow {
  /** The provider and account: one row each. */
  readonly key: string;
  readonly provider: string;
  /** The tile and meter hue: the Harness, or `neutral` for a provider without one. */
  readonly hue: string;
  readonly name: string;
  /** "on Vega Studio" when the provider has rows for other accounts; null otherwise. */
  readonly hosts: string | null;
  /** "from CodexBar", "from Claude Code": where the readings came from, shown last. */
  readonly source: string;
  /** "Max · live" while a session runs, else "Pro · as of 40m ago" / "as of 13:01". */
  readonly caption: string;
  /** "live", "as of 40m ago": the caption's freshness alone. */
  readonly fresh: string;
  readonly windows: ReadonlyArray<LimitWindow>;
}

const KIND_LABELS = new Map([
  ["five-hour", "5-hour window"],
  ["weekly", "Weekly"],
]);

const KIND_ORDER = ["five-hour", "weekly"];

const kindRank = (kind: string) => {
  const i = KIND_ORDER.indexOf(kind);

  return i === -1 ? KIND_ORDER.length : i;
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const windowLabel = (limit: Limit) => {
  const kind = KIND_LABELS.get(limit.kind) ?? capitalize(limit.kind.replace(/-/g, " "));

  return limit.scope === null ? kind : `${kind} · ${limit.scope}`;
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const pad = (n: number) => String(n).padStart(2, "0");

/** "in 1h 48m" within a day, else "Thu 09:00" (local time). */
export const resetPhrase = (resetsAt: string, now: number): string => {
  const at = Date.parse(resetsAt);
  const ms = at - now;

  if (ms <= 0) return "now";

  if (ms < 86_400_000) {
    const minutes = Math.ceil(ms / 60_000);
    const h = Math.floor(minutes / 60);

    return h === 0 ? `in ${minutes}m` : `in ${h}h ${pad(minutes % 60)}m`;
  }

  const d = new Date(at);

  return `${DAYS[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const STATUS_WORDS: Readonly<Record<Limit["status"], string | null>> = {
  ok: null,
  warning: "Near the limit",
  reached: "Limit reached",
};

const note = (limit: Limit, now: number): string => {
  const words = STATUS_WORDS[limit.status];
  const reset = limit.resetsAt === null ? null : `resets ${resetPhrase(limit.resetsAt, now)}`;

  if (words === null) return reset === null ? "" : capitalize(reset);

  return reset === null ? words : `${words} · ${reset}`;
};

/** A status-only reading (OpenCode): empty when reached, else full; its words say the rest. */
const filledCells = (used: number | null, status: Limit["status"]) => {
  if (used !== null) return leftCells(used, METER_CELLS);

  return status === "reached" ? 0 : METER_CELLS;
};

const paceOf = (f: Forecast | null): LimitWindow["pace"] =>
  f === null
    ? null
    : {
        cell: paceCell(f, METER_CELLS),
        words: [paceWords(f), runWords(f)].filter((w) => w !== null).join(" · "),
        sessions: sessionWords(f),
      };

const limitWindow = (limit: Limit, now: number, hasFiveHour: boolean): LimitWindow => {
  const used = limit.usedPercent;

  return {
    key: planLimitKey(limit),
    label: windowLabel(limit),
    left: used === null ? null : leftPhrase(used),
    filledCells: filledCells(used, limit.status),
    note: note(limit, now),
    pace: paceOf(forecast(limit, now, hasFiveHour)),
  };
};

/** One Host's Plan Limits, with the name the page shows for it. */
export interface HostLimits {
  readonly key: string;
  readonly label: string;
  readonly limits: ReadonlyArray<Limit>;
}

/** Parsed, not compared as text: `…:00Z` sorts after `…:00.500Z` as a string. */
const newer = (a: Limit, b: Limit) => Date.parse(a.observedAt) > Date.parse(b.observedAt);

/** Keeps the newest reading per (`provider`, `account`, `kind`, `scope`): each Host may report the same plan. */
export const latestLimits = (limits: ReadonlyArray<Limit>): ReadonlyArray<Limit> => {
  const newest = new Map<string, Limit>();

  for (const l of limits) {
    const key = planLimitKey(l);
    const seen = newest.get(key);

    if (seen === undefined || newer(l, seen)) newest.set(key, l);
  }

  return [...newest.values()];
};

const rowKey = (l: Pick<Limit, "provider" | "account">) => JSON.stringify([l.provider, l.account]);

/**
 * CodexBar first: a provider CodexBar reports shows only CodexBar's readings, and its
 * accountless ones join the provider's one account. Returns null for a reading not shown.
 */
const codexBarFirst = (limits: ReadonlyArray<Limit>): ((l: Limit) => Limit | null) => {
  const accounts = new Map<string, Set<string>>();
  const viaCodexBar = new Set<string>();

  for (const l of limits) {
    if (l.source !== "codexbar") continue;
    viaCodexBar.add(l.provider);

    if (l.account !== null)
      accounts.set(l.provider, (accounts.get(l.provider) ?? new Set()).add(l.account));
  }

  return (l) => {
    if (viaCodexBar.has(l.provider) && l.source !== "codexbar") return null;
    const only = accounts.get(l.provider);

    return l.account === null && only?.size === 1 ? { ...l, account: [...only][0] ?? null } : l;
  };
};

const shownLimits = (hosts: ReadonlyArray<HostLimits>): ReadonlyArray<HostLimits> => {
  const resolve = codexBarFirst(hosts.flatMap((h) => h.limits));

  return hosts.map((h) => ({
    ...h,
    limits: h.limits.flatMap((l) => resolve(l) ?? []),
  }));
};

export const providerName = (provider: string, harness: string | null): string =>
  harnessEntry(harness ?? provider)?.name ?? knownProviderName(provider);

const sourceName = (l: Limit) =>
  l.source === "codexbar" ? "CodexBar" : providerName(l.harness ?? l.provider, l.harness);

const sourceCaption = (list: ReadonlyArray<Limit>) =>
  `from ${[...new Set(list.map(sourceName))].join(" and ")}`;

/** Names of the Hosts reporting each provider and account, in the order given. */
const hostsByRow = (hosts: ReadonlyArray<HostLimits>) => {
  const names = new Map<string, Array<string>>();

  for (const host of hosts) {
    for (const l of host.limits) {
      const seen = names.get(rowKey(l)) ?? [];

      if (!seen.includes(host.label)) names.set(rowKey(l), [...seen, host.label]);
    }
  }

  return names;
};

/** Providers with a row, counted once however many accounts they have. */
export const providerCount = (rows: ReadonlyArray<LimitRow>): number =>
  new Set(rows.map((r) => r.provider)).size;

/** Past this many providers the rows scroll inside the card instead of growing the page. */
export const VISIBLE_PROVIDERS = 4;

const hasFiveHourFor = (list: ReadonlyArray<Limit>, l: Limit) =>
  list.some((w) => planLimitKey(w) === planLimitKey({ ...l, kind: "five-hour", scope: null }));

const row = (
  list: ReadonlyArray<Limit>,
  now: number,
  running: ReadonlySet<string>
): Omit<LimitRow, "hosts"> => {
  const [first] = list;

  if (first === undefined) throw new Error("a row has at least one reading");
  const sorted = [...list].sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
  const newest = list.reduce((a, b) => (newer(b, a) ? b : a));
  const plan = [...list].sort((a, b) => (newer(a, b) ? -1 : 1)).find((l) => l.plan !== null);
  const harness = first.harness;

  const fresh = limitAge(
    Date.parse(newest.observedAt),
    now,
    harness !== null && running.has(harness)
  );

  return {
    key: rowKey(first),
    provider: first.provider,
    hue: harness ?? "neutral",
    name: providerName(first.provider, harness),
    source: sourceCaption(sorted),
    caption: plan?.plan == null ? capitalize(fresh) : `${planName(plan.plan)} · ${fresh}`,
    fresh,
    windows: sorted.map((l) => limitWindow(l, now, hasFiveHourFor(list, l))),
  };
};

/**
 * One row per provider and account. The same account merges across Hosts, newest reading
 * per window; a provider with several accounts labels each row with the Hosts reporting it.
 * Where CodexBar reports a provider, its readings replace the Harness's.
 * `running`: Harnesses with a session running now; only their fresh values read "live".
 */
export const limitRows = (
  reported: ReadonlyArray<HostLimits>,
  now: number,
  running: ReadonlySet<string>
): ReadonlyArray<LimitRow> => {
  const hosts = shownLimits(reported);
  const groups = new Map<string, Array<Limit>>();

  for (const l of latestLimits(hosts.flatMap((h) => h.limits))) {
    groups.set(rowKey(l), [...(groups.get(rowKey(l)) ?? []), l]);
  }

  const reporting = hostsByRow(hosts);
  const rows = [...groups.values()].map((list) => row(list, now, running));
  const accounts = (provider: string) => rows.filter((r) => r.provider === provider).length;

  return rows
    .map((r) => ({
      ...r,
      hosts: accounts(r.provider) > 1 ? `on ${(reporting.get(r.key) ?? []).join(", ")}` : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || (a.hosts ?? "").localeCompare(b.hosts ?? ""));
};
