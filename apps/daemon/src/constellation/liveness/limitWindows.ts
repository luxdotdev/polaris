import {
  planLimitWindowAbsent,
  scopeCovers,
  sessionProviders,
  type PlanLimit,
} from "@polaris/protocol";

export interface Seat {
  readonly harness: string;
  readonly model: string | null;
}

/** Preflight cannot attribute an account-keyed reading to a seat (ADR 0130). */
export const reachedWindows = (
  seat: Seat,
  limits: ReadonlyArray<PlanLimit>,
  now: number,
  connectedProviders: ReadonlyArray<string> | null = null,
  absent = planLimitWindowAbsent(limits)
) => {
  const providers = sessionProviders({ ...seat, connectedProviders });

  return limits.filter(
    (limit) =>
      limit.account === null &&
      (providers === null ? limit.harness === seat.harness : providers.includes(limit.provider)) &&
      !absent(limit) &&
      (limit.status === "reached" || limit.usedPercent === 100) &&
      (limit.scope === null || scopeCovers(limit.scope, seat.model)) &&
      (limit.resetsAt === null || Date.parse(limit.resetsAt) > now)
  );
};

/** Unknown resets are not guessed; otherwise every reached window must have reset. */
export const resetOf = (windows: ReadonlyArray<PlanLimit>) =>
  windows.some((limit) => limit.resetsAt === null)
    ? null
    : (windows
        .flatMap((limit) => limit.resetsAt ?? [])
        .sort()
        .at(-1) ?? null);
