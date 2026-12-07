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

/** Readings of one window whose resets land this close together belong to the same cycle. */
const SAME_CYCLE_MS = 30 * 60_000;

export interface UsageLow {
  readonly limit: Limit;
  /** What's left, 0–100; null when the Harness reported only a status. */
  readonly left: number | null;
  /** The window refuses work until it resets. */
  readonly reached: boolean;
  /** Keys the close: (`kind`, `scope`). */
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
  readonly harness: string;
  readonly model: string | null;
  /** The notices the user closed, at most one per window. */
  readonly dismissed: ReadonlyArray<UsageDismissal>;
  /** A window whose reset has passed is read as reset (harness/limits/README.md, Gaps). */
  readonly now: number;
}

/** Words a scope groups Models with, never part of a Model's name. */
const FILLER = new Set(["model", "models", "the", "all", "family"]);

const tokens = (name: string) =>
  name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t !== "" && !FILLER.has(t));

const numeric = (t: string | undefined) => t !== undefined && /^\d+$/.test(t);

/** One alternative's words, in order, inside the Model's, not stopping inside a version. */
const covers = (want: ReadonlyArray<string>, have: ReadonlyArray<string>) =>
  want.length > 0 &&
  have.some(
    (_, i) =>
      want.every((w, j) => have[i + j] === w) &&
      !(numeric(want.at(-1)) && numeric(have[i + want.length]))
  );

/**
 * "Opus" covers `claude-opus-5-5`, "Gemini Models" `gemini-4-neon`, "Claude and GPT models"
 * both families; "GPT-5" never covers `gpt-5.5`.
 */
export const scopeCovers = (scope: string, model: string | null): boolean => {
  if (model === null) return false;
  const have = tokens(model);

  return scope
    .split(/\s*(?:,|&|\band\b|\bor\b)\s*/i)
    .some((alternative) => covers(tokens(alternative), have));
};

const leftOf = (limit: Limit) =>
  limit.usedPercent === null ? null : 100 - Math.min(100, Math.max(0, limit.usedPercent));

const keyOf = (limit: Limit) => `${limit.kind}\u0000${limit.scope ?? ""}`;

const low = (limit: Limit): UsageLow | null => {
  const left = leftOf(limit);
  const reached = limit.status === "reached" || left === 0;
  const near = limit.status === "warning" || (left !== null && left <= USAGE_LOW_LEFT);

  return reached || near ? { limit, left, reached, key: keyOf(limit) } : null;
};

const expired = (limit: Limit, now: number) =>
  limit.resetsAt !== null && Date.parse(limit.resetsAt) <= now;

const sameCycle = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : Math.abs(Date.parse(a) - Date.parse(b)) < SAME_CYCLE_MS;

/** Closed, and in the same cycle with no less left and not reached. */
const isDismissed = (u: UsageLow, dismissed: UsageLowInput["dismissed"]) =>
  dismissed.some(
    (d) =>
      d.key === u.key &&
      !u.reached &&
      (u.left ?? -1) >= d.left &&
      sameCycle(d.resetsAt, u.limit.resetsAt)
  );

/** Reached first, then least left; a status-only warning ranks as the limit itself. */
const urgency = (u: UsageLow) => (u.reached ? -1 : (u.left ?? 0));

/** The window to warn about, or null; a closed one steps aside for the next. */
export const usageLow = (input: UsageLowInput): UsageLow | null =>
  input.limits
    .filter((l) => l.harness === input.harness && !expired(l, input.now))
    .filter((l) => l.scope === null || scopeCovers(l.scope, input.model))
    .map(low)
    .filter((u) => u !== null)
    .filter((u) => !isDismissed(u, input.dismissed))
    .toSorted((a, b) => urgency(a) - urgency(b))[0] ?? null;

/** Records a close, replacing an earlier one of the same window. */
export const dismissUsage = (
  dismissed: ReadonlyArray<UsageDismissal>,
  u: UsageLow
): ReadonlyArray<UsageDismissal> => [
  ...dismissed.filter((d) => d.key !== u.key),
  { key: u.key, left: u.left ?? -1, resetsAt: u.limit.resetsAt },
];
