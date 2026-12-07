/**
 * Usage running low (DESIGN.md, The composer: Usage running low): the Plan Limit window, of
 * those covering the session's providers and Model, nearest its limit once 10% or less is left
 * or the Harness says it is near or at it.
 */
import { type PlanLimit, planLimitKey } from "@polaris/protocol";
import type { Plain } from "../../../../shared/api.ts";

type Limit = Plain<PlanLimit>;

/** At or below this share left (percent), a window is running low. */
export const USAGE_LOW_LEFT = 10;

export interface UsageLow {
  readonly limit: Limit;
  /** What's left, 0–100; null when the Harness reported only a status. */
  readonly left: number | null;
  /** The window refuses work until it resets. */
  readonly reached: boolean;
  /** Keys the close: (Host, Harness, `provider`, `account`, `kind`, `scope`). */
  readonly key: string;
}

/** A closed notice: its window, what was left (-1 for a status-only reading) and its reset. */
export interface UsageDismissal {
  readonly key: string;
  readonly hostKey: string;
  /** The window's `planLimitKey`, to see it recover on this Host from any session. */
  readonly window: string;
  readonly left: number;
  readonly resetsAt: string | null;
}

export interface UsageLowInput {
  readonly limits: ReadonlyArray<Limit>;
  readonly hostKey: string;
  readonly harness: string;
  readonly model: string | null;
  /** From `sessionProviders`; null or absent matches by Harness instead. */
  readonly providers?: ReadonlyArray<string> | null;
  /** The notices the user closed, at most one per window (`dismissUsage`). */
  readonly dismissed: ReadonlyArray<UsageDismissal>;
  /** A window whose reset has passed is read as reset (harness/limits/README.md, Gaps). */
  readonly now: number;
}

/** Words a scope groups Models with, never part of a Model's name. */
const FILLER = new Set(["model", "models", "the", "all", "family"]);

/** Words a Model id may add to the name its scope uses ("gpt-5.3-codex-spark" is "GPT-5.3 Spark"). */
const QUALIFIERS = new Set(["codex", "thinking", "think", "fast", "latest", "preview"]);

/** A snapshot date (`20261001`): part of the id, never a version. */
const SNAPSHOT = /^\d{8}$/;

/** Lowercase words, letters and digits apart ("opus4" is "opus", "4"). */
const tokens = (name: string) =>
  name
    .toLowerCase()
    .split(/[^a-z0-9]+|(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/)
    .filter((t) => t !== "" && !FILLER.has(t) && !SNAPSHOT.test(t));

const numeric = (t: string | undefined) => t !== undefined && /^\d+$/.test(t);

/** Where `want` ends inside `have` from `start`, skipping qualifiers between its words; -1 if not. */
const endOfMatch = (want: ReadonlyArray<string>, have: ReadonlyArray<string>, start: number) => {
  let k = start;

  for (const w of want) {
    while (have[k] !== w && k > start && QUALIFIERS.has(have[k] ?? "")) k++;

    if (have[k] !== w) return -1;
    k++;
  }

  return k;
};

/** One alternative inside the Model's words, never stopping inside a version. */
const covers = (want: ReadonlyArray<string>, have: ReadonlyArray<string>) =>
  want.length > 0 &&
  have.some((_, i) => {
    const end = endOfMatch(want, have, i);

    return end !== -1 && !(numeric(want.at(-1)) && numeric(have[end]));
  });

/** An alias without a version ("opus") names its family: the scope's version doesn't count. */
const unversioned = (want: ReadonlyArray<string>, have: ReadonlyArray<string>) =>
  !have.some(numeric) &&
  covers(
    want.filter((t) => !numeric(t)),
    have
  );

/**
 * "Opus" covers `claude-opus-5-5`, "Opus 5.5" the `opus` alias, "GPT-5.3 Spark"
 * `gpt-5.3-codex-spark`, "Claude and GPT models" both families; "GPT-5" never covers `gpt-5.5`.
 */
export const scopeCovers = (scope: string, model: string | null): boolean => {
  if (model === null) return false;
  const have = tokens(model);

  return scope.split(/\s*(?:,|&|\band\b|\bor\b)\s*/i).some((alternative) => {
    const want = tokens(alternative);

    return covers(want, have) || unversioned(want, have);
  });
};

const leftOf = (limit: Limit) =>
  limit.usedPercent === null ? null : 100 - Math.min(100, Math.max(0, limit.usedPercent));

const low = (limit: Limit, key: string): UsageLow | null => {
  const left = leftOf(limit);
  const reached = limit.status === "reached" || left === 0;
  const near = limit.status === "warning" || (left !== null && left <= USAGE_LOW_LEFT);

  return reached || near ? { limit, left, reached, key } : null;
};

const expired = (limit: Limit, now: number) =>
  limit.resetsAt !== null && Date.parse(limit.resetsAt) <= now;

const accountOf = (limit: Limit) => JSON.stringify([limit.provider, limit.account]);

/** Plans with no 5-hour window, by provider (Claude Ultra, formerly Max 20x). */
const NO_FIVE_HOUR = new Map([["claude", new Set(["ultra"])]]);

const noFiveHour = (l: Limit) =>
  l.plan !== null && (NO_FIVE_HOUR.get(l.provider)?.has(l.plan) ?? false);

/** The newer reading; on a tie, the one whose plan has no 5-hour window, so a tie never warns. */
const newer = (a: Limit, b: Limit) => {
  const diff = Date.parse(a.observedAt) - Date.parse(b.observedAt);

  return diff > 0 || (diff === 0 && noFiveHour(a)) ? a : b;
};

/**
 * A 5-hour window an account's plan doesn't have: its plan is the one its newest reading of any
 * kind names, and a 5-hour row labelled with a plan without one is a placeholder.
 */
const lacksWindow = (limits: ReadonlyArray<Limit>) => {
  const latest = new Map<string, Limit>();

  for (const l of limits) {
    const seen = latest.get(accountOf(l));

    if (l.plan !== null) latest.set(accountOf(l), seen === undefined ? l : newer(l, seen));
  }

  return (l: Limit) => {
    const plan = latest.get(accountOf(l));

    return l.kind === "five-hour" && (noFiveHour(l) || (plan !== undefined && noFiveHour(plan)));
  };
};

type View = Omit<UsageLowInput, "dismissed">;

const drawsOn = (l: Limit, view: View) =>
  (view.providers ?? null) === null
    ? l.harness === view.harness
    : (view.providers ?? []).includes(l.provider);

/** The windows this session draws on, read now. */
const candidates = (view: View): ReadonlyArray<Limit> => {
  const absent = lacksWindow(view.limits);

  return view.limits.filter(
    (l) =>
      drawsOn(l, view) &&
      !absent(l) &&
      !expired(l, view.now) &&
      (l.scope === null || scopeCovers(l.scope, view.model))
  );
};

const keyOf = (view: View, l: Limit) =>
  JSON.stringify([view.hostKey, view.harness, l.provider, l.account, l.kind, l.scope]);

/** Closed and not reached: until a known reset passes, or with none, while no less is left. */
const holds = (d: UsageDismissal, u: UsageLow, now: number) =>
  d.key === u.key &&
  !u.reached &&
  (d.resetsAt === null ? (u.left ?? -1) >= d.left : Date.parse(d.resetsAt) > now);

/** Reached first, then measured readings by what's left, then status-only warnings. */
const urgency = (u: UsageLow): readonly [number, number] => {
  if (u.reached) return [0, 0];

  return u.left === null ? [2, 0] : [1, u.left];
};

const byUrgency = (a: UsageLow, b: UsageLow) => {
  const [ra, la] = urgency(a);
  const [rb, lb] = urgency(b);

  return ra - rb || la - lb;
};

/** Every window low now, closed or not, most urgent first. */
const lowWindows = (view: View): ReadonlyArray<UsageLow> =>
  candidates(view)
    .map((l) => low(l, keyOf(view, l)))
    .filter((u) => u !== null)
    .toSorted(byUrgency);

/** The window to warn about, or null; a closed one steps aside for the next. */
export const usageLow = (input: UsageLowInput): UsageLow | null =>
  lowWindows(input).find((u) => !input.dismissed.some((d) => holds(d, u, input.now))) ?? null;

/** Whether some window is low and not yet past its reset at `now`: only then does the clock run. */
export const usageMayRunLow = (view: View): boolean => lowWindows(view).length > 0;

/** Records a close, replacing an earlier one of the same window. */
export const dismissUsage = (
  dismissed: ReadonlyArray<UsageDismissal>,
  u: UsageLow,
  hostKey: string
): ReadonlyArray<UsageDismissal> => [
  ...dismissed.filter((d) => d.key !== u.key),
  {
    key: u.key,
    hostKey,
    window: planLimitKey(u.limit),
    left: u.left ?? -1,
    resetsAt: u.limit.resetsAt,
  },
];

/** What a close's life reads: the Host's Plan Limits and the time, never the session. */
export type HostReadings = Pick<UsageLowInput, "limits" | "hostKey" | "now">;

/** With no known reset: this Host's reading of the closed window shows it no longer low. */
const recovered = (d: UsageDismissal, view: HostReadings) =>
  d.resetsAt === null &&
  d.hostKey === view.hostKey &&
  view.limits.some((l) => planLimitKey(l) === d.window && low(l, d.key) === null);

/**
 * The closes still in force, whatever session is in view: one is forgotten once its known reset
 * passes or its window is seen to recover, so the next time it runs low it shows again.
 */
export const liveDismissals = (
  input: HostReadings & Pick<UsageLowInput, "dismissed">
): ReadonlyArray<UsageDismissal> =>
  input.dismissed.filter(
    (d) => (d.resetsAt === null || Date.parse(d.resetsAt) > input.now) && !recovered(d, input)
  );
