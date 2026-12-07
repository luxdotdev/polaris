/**
 * Usage running low (DESIGN.md, The composer: Usage running low): the Plan Limit window, of
 * those covering the session's Harness and Model, nearest its limit once 10% or less is left
 * or the Harness says it is near or at it.
 */
import type { PlanLimit } from "@polaris/protocol";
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
  /** Keys the close: (Host, Harness, `kind`, `scope`). */
  readonly key: string;
}

/** A closed notice: its window, what was left (-1 for a status-only reading) and its reset. */
export interface UsageDismissal {
  readonly key: string;
  readonly left: number;
  readonly resetsAt: string | null;
}

export interface UsageLowInput {
  readonly limits: ReadonlyArray<Limit>;
  readonly hostKey: string;
  readonly harness: string;
  readonly model: string | null;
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

/** Closed, its reset not yet passed, with no less left and not reached. */
const holds = (d: UsageDismissal, u: UsageLow, now: number) =>
  d.key === u.key &&
  !u.reached &&
  (u.left ?? -1) >= d.left &&
  (d.resetsAt === null || Date.parse(d.resetsAt) > now);

/** Reached first, then measured readings by what's left; a status-only warning after those ≤10%. */
const urgency = (u: UsageLow) => {
  if (u.reached) return -1;

  return u.left ?? USAGE_LOW_LEFT + 1;
};

/** Every window low now, closed or not, most urgent first. */
const lowWindows = (input: Omit<UsageLowInput, "dismissed">): ReadonlyArray<UsageLow> =>
  input.limits
    .filter((l) => l.harness === input.harness && !expired(l, input.now))
    .filter((l) => l.scope === null || scopeCovers(l.scope, input.model))
    .map((l) => low(l, JSON.stringify([input.hostKey, input.harness, l.kind, l.scope])))
    .filter((u) => u !== null)
    .toSorted((a, b) => urgency(a) - urgency(b));

/** The window to warn about, or null; a closed one steps aside for the next. */
export const usageLow = (input: UsageLowInput): UsageLow | null =>
  lowWindows(input).find((u) => !input.dismissed.some((d) => holds(d, u, input.now))) ?? null;

/** Whether any window could warn, ignoring closes and the clock: only then does it need `now`. */
export const usageMayRunLow = (input: Omit<UsageLowInput, "dismissed" | "now">): boolean =>
  lowWindows({ ...input, now: Number.NEGATIVE_INFINITY }).length > 0;

/** Records a close, replacing an earlier one of the same window. */
export const dismissUsage = (
  dismissed: ReadonlyArray<UsageDismissal>,
  u: UsageLow
): ReadonlyArray<UsageDismissal> => [
  ...dismissed.filter((d) => d.key !== u.key),
  { key: u.key, left: u.left ?? -1, resetsAt: u.limit.resetsAt },
];

/**
 * The closes still in force: one is forgotten once its reset passes or its window recovers
 * (no longer low), so the next time it runs low it shows again.
 */
export const liveDismissals = (input: UsageLowInput): ReadonlyArray<UsageDismissal> => {
  const lowKeys = new Set(lowWindows(input).map((u) => u.key));

  return input.dismissed.filter(
    (d) => lowKeys.has(d.key) && (d.resetsAt === null || Date.parse(d.resetsAt) > input.now)
  );
};
