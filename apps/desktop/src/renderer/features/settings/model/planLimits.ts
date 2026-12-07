/**
 * Plan Limits for Settings → Usage (DESIGN.md, Settings): one row per Harness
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
  readonly harness: string;
  readonly name: string;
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

/** Keeps the newest reading per (`provider`, `account`, `kind`, `scope`): each Host may report the same plan. */
export const latestLimits = (limits: ReadonlyArray<Limit>): ReadonlyArray<Limit> => {
  const newest = new Map<string, Limit>();

  for (const l of limits) {
    const key = planLimitKey(l);
    const seen = newest.get(key);

    if (seen === undefined || seen.observedAt < l.observedAt) newest.set(key, l);
  }

  return [...newest.values()];
};

/** `running`: Harnesses with a session running now; only their fresh values read "live". */
export const limitRows = (
  limits: ReadonlyArray<Limit>,
  now: number,
  running: ReadonlySet<string>
): ReadonlyArray<LimitRow> => {
  const byHarness = new Map<string, Array<Limit>>();

  for (const l of latestLimits(limits)) {
    const group = l.harness ?? l.provider;
    byHarness.set(group, [...(byHarness.get(group) ?? []), l]);
  }

  return [...byHarness.entries()].map(([harness, list]) => {
    const sorted = [...list].sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
    const observed = list.reduce((a, b) => (a > b.observedAt ? a : b.observedAt), "");
    const plan = list.find((l) => l.plan !== null)?.plan ?? null;
    const fresh = limitAge(Date.parse(observed), now, running.has(harness));

    return {
      harness,
      name: harnessEntry(harness)?.name ?? harness,
      caption: plan === null ? capitalize(fresh) : `${capitalize(plan)} · ${fresh}`,
      fresh,
      windows: sorted.map((l) =>
        limitWindow(
          l,
          now,
          list.some(
            (w) => planLimitKey(w) === planLimitKey({ ...l, kind: "five-hour", scope: null })
          )
        )
      ),
    };
  });
};
