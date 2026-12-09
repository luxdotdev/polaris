import {
  claudePlanWindows,
  planLimitResetPassed,
  type AgentSession,
  type PlanLimit,
} from "@polaris/protocol";
import type { QuotaSnapshot } from "../../usage/service.ts";
import { reachedWindows, type Seat } from "./limitWindows.ts";

export interface SeatQuota {
  readonly hold: boolean;
  readonly windows: ReadonlyArray<PlanLimit>;
}

/** The same dispatch policy at placement and at the worker's first Turn (ADR 0130). */
export const decideSeatQuota = (
  seat: Seat,
  existing: AgentSession | undefined,
  snapshot: QuotaSnapshot,
  now: number,
  connectedProviders: ReadonlyArray<string> | null = null
): SeatQuota => {
  const plan = claudePlanWindows(snapshot.limits, snapshot.plans);
  const ultraSince = plan.ultraSince(null);

  const obsolete =
    existing?.fiveHourLimitAt !== undefined &&
    ultraSince !== null &&
    Date.parse(ultraSince) >= Date.parse(existing.fiveHourLimitAt);

  const hold =
    existing?.state === "limited" &&
    existing.harness === seat.harness &&
    existing.model === seat.model &&
    !planLimitResetPassed(existing.limitResetsAt, now) &&
    !obsolete;

  return {
    hold,
    windows: reachedWindows(seat, snapshot.limits, now, connectedProviders, plan.absent),
  };
};

export const allowsSeat = ({ hold, windows }: SeatQuota) => !hold && windows.length === 0;
