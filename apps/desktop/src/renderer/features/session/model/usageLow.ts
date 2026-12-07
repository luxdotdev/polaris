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
  /** Keys the close: (`kind`, `scope`). */
  readonly key: string;
}

export interface UsageLowInput {
  readonly limits: ReadonlyArray<Limit>;
  readonly harness: string;
  readonly model: string | null;
  /** The user closed this window's notice at this share left (or a status-only reading at -1). */
  readonly dismissed: { readonly key: string; readonly left: number } | null;
}

const tokens = (name: string) =>
  name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** "Opus" covers "opus" and "claude-opus-5-5": the scope's words, in order, inside the Model id. */
export const scopeCovers = (scope: string, model: string | null): boolean => {
  if (model === null) return false;
  const want = tokens(scope);
  const have = tokens(model);

  if (want.length === 0) return false;

  return have.some((_, i) => want.every((w, j) => have[i + j] === w));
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

/** Reached first, then least left; a status-only warning ranks as the limit itself. */
const urgency = (u: UsageLow) => (u.reached ? -1 : (u.left ?? 0));

const stillDismissed = (u: UsageLow, dismissed: UsageLowInput["dismissed"]) =>
  dismissed !== null && dismissed.key === u.key && !u.reached && (u.left ?? -1) >= dismissed.left;

/** The window to warn about, or null; closing it holds until less is left or it is reached. */
export const usageLow = (input: UsageLowInput): UsageLow | null => {
  const found = input.limits
    .filter((l) => l.harness === input.harness)
    .filter((l) => l.scope === null || scopeCovers(l.scope, input.model))
    .map(low)
    .filter((u) => u !== null)
    .toSorted((a, b) => urgency(a) - urgency(b))[0];

  return found === undefined || stillDismissed(found, input.dismissed) ? null : found;
};
