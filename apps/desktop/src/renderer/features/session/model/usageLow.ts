/**
 * Usage running low (DESIGN.md, The composer: Usage running low): the Plan Limit window, of
 * those covering the session's providers and Model, nearest its limit once 10% or less is left
 * or the Harness says it is near or at it.
 */
import {
  claudePlanWindows,
  type PlanEvidence,
  type PlanLimit,
  planLimitKey,
  planLimitResetPassed,
  scopeCovers,
} from "@polaris/protocol";
import type { Plain } from "../../../../shared/api.ts";

export { scopeCovers };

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
  /** The Host's newest named plans: a Claude Ultra account has no five-hour window (ADR 0130). */
  readonly plans: ReadonlyArray<Plain<PlanEvidence>>;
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

const leftOf = (limit: Limit) =>
  limit.usedPercent === null ? null : 100 - Math.min(100, Math.max(0, limit.usedPercent));

const low = (limit: Limit, key: string): UsageLow | null => {
  const left = leftOf(limit);
  const reached = limit.status === "reached" || left === 0;
  const near = limit.status === "warning" || (left !== null && left <= USAGE_LOW_LEFT);

  return reached || near ? { limit, left, reached, key } : null;
};

type View = Omit<UsageLowInput, "dismissed">;

const drawsOn = (l: Limit, view: View) =>
  (view.providers ?? null) === null
    ? l.harness === view.harness
    : (view.providers ?? []).includes(l.provider);

/** The windows this session draws on, read now. */
const candidates = (view: View): ReadonlyArray<Limit> => {
  const { absent } = claudePlanWindows(view.limits, view.plans);

  return view.limits.filter(
    (l) =>
      drawsOn(l, view) &&
      !absent(l) &&
      !planLimitResetPassed(l.resetsAt, view.now) &&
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
