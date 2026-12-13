/**
 * A Host's Schedules (ADR 0145) as its feed carries them: the Snapshot's list, then the
 * `Schedule*` events folded in order.
 */
import {
  carryScheduleAutomaticAt,
  type DomainEvent,
  type EventEnvelope,
  type Schedule,
  ScheduleFiringOutcome,
  sameScheduleFiring,
  settleScheduleFiring,
} from "@polaris/protocol";
import { Match } from "effect";
import { asPlain, type Plain } from "./plain.ts";

export type ScheduleData = Plain<Schedule>;

/** By Schedule id. */
export type HostSchedules = ReadonlyMap<string, ScheduleData>;

export type ScheduleEvent = Extract<DomainEvent, { readonly _tag: `Schedule${string}` }>;

export const schedulesFromSnapshot = (schedules: ReadonlyArray<ScheduleData> = []): HostSchedules =>
  new Map(schedules.map((s) => [s.id, s]));

/** The Schedule with some fields changed; a missing one stays missing. */
const patch = (
  schedules: HostSchedules,
  id: string,
  change: (schedule: ScheduleData) => Partial<ScheduleData>
): HostSchedules => {
  const schedule = schedules.get(id);

  if (schedule === undefined) return schedules;

  return new Map(schedules).set(id, { ...schedule, ...change(schedule) });
};

const without = (schedules: HostSchedules, id: string): HostSchedules => {
  const next = new Map(schedules);

  next.delete(id);

  return next;
};

/** One `Schedule*` event onto the Host's Schedules; `at` is when it was committed. */
export const applyScheduleEvent = (
  schedules: HostSchedules,
  event: ScheduleEvent,
  at: EventEnvelope["occurredAt"]
): HostSchedules =>
  Match.valueTags(event, {
    ScheduleCreated: ({ schedule }) => new Map(schedules).set(schedule.id, schedule),
    ScheduleChanged: ({ schedule }) =>
      new Map(schedules).set(schedule.id, {
        ...asPlain(schedule),
        ...carryScheduleAutomaticAt(schedules.get(schedule.id), schedule),
      }),
    SchedulePaused: ({ scheduleId, reason }) =>
      patch(schedules, scheduleId, () => ({
        state: "paused",
        pauseReason: reason,
        nextFiringAt: null,
      })),
    ScheduleResumed: ({ scheduleId, nextFiringAt }) =>
      patch(schedules, scheduleId, () => ({
        state: "active",
        pauseReason: null,
        nextFiringAt,
        consecutiveFailures: 0,
      })),
    ScheduleCancelled: ({ scheduleId }) => without(schedules, scheduleId),
    ScheduleHandedOff: ({ scheduleId, handoff, nextFiringAt }) =>
      patch(schedules, scheduleId, (schedule) => ({
        nextFiringAt: handoff.manual ? schedule.nextFiringAt : nextFiringAt,
        pending: [...schedule.pending.filter((h) => !sameScheduleFiring(h, handoff)), handoff],
      })),
    ScheduleFired: (e) =>
      patch(schedules, e.scheduleId, (schedule) =>
        settleScheduleFiring(
          schedule,
          e,
          at,
          ScheduleFiringOutcome.cases.Fired.make({ sessionId: e.sessionId, turnId: e.turnId }),
          0
        )
      ),
    ScheduleSkipped: (e) =>
      patch(schedules, e.scheduleId, (schedule) =>
        settleScheduleFiring(
          schedule,
          e,
          at,
          ScheduleFiringOutcome.cases.Skipped.make({ reason: e.reason })
        )
      ),
    ScheduleFailed: (e) =>
      patch(schedules, e.scheduleId, (schedule) =>
        settleScheduleFiring(
          schedule,
          e,
          at,
          ScheduleFiringOutcome.cases.Failed.make({ reason: e.reason, detail: e.detail }),
          e.consecutiveFailures
        )
      ),
  });

/**
 * Trouble worth telling the user about (ADR 0145): a pause Polaris made, a time missed past its
 * grace, or a firing refused for authority or the running limit. A skip for overlap stays quiet.
 */
export type ScheduleAlert = {
  /** One per event: its Schedule, kind and commit time. */
  readonly id: string;
  readonly scheduleId: ScheduleData["id"];
  readonly at: EventEnvelope["occurredAt"];
} & (
  | { readonly kind: "paused"; readonly reason: "failures" | "target" | "invalid" }
  | { readonly kind: "skipped"; readonly scheduledFor: string; readonly missed: number }
  | {
      readonly kind: "refused";
      readonly reason: "revoked" | "limit";
      readonly scheduledFor: string;
    }
);

/** The alert `event` raises for a Schedule already listed; null for everything else. */
export const scheduleAlertOf = (
  schedules: HostSchedules,
  event: ScheduleEvent,
  at: EventEnvelope["occurredAt"]
): ScheduleAlert | null => {
  if (!("scheduleId" in event) || !schedules.has(event.scheduleId)) return null;

  const base = {
    id: `${event.scheduleId}\u0000${event._tag}\u0000${at}`,
    scheduleId: event.scheduleId,
    at,
  };

  return Match.value(event).pipe(
    Match.withReturnType<ScheduleAlert | null>(),
    Match.tag("SchedulePaused", ({ reason }) =>
      reason === "requested" || reason === "user" ? null : { ...base, kind: "paused", reason }
    ),
    Match.tag("ScheduleSkipped", ({ reason, scheduledFor, missed }) =>
      reason === "missed" ? { ...base, kind: "skipped", scheduledFor, missed } : null
    ),
    Match.tag("ScheduleFailed", ({ reason, scheduledFor }) =>
      reason === "revoked" || reason === "limit"
        ? { ...base, kind: "refused", reason, scheduledFor }
        : null
    ),
    Match.orElse(() => null)
  );
};

/** How many alerts a Host model keeps; older ones have been shown by then. */
export const SCHEDULE_ALERTS_KEPT = 20;

/** Soonest next firing first; paused and done ones last, newest first. */
export const scheduleOrder = (schedules: HostSchedules): ReadonlyArray<ScheduleData> =>
  [...schedules.values()].sort((a, b) => {
    if (a.nextFiringAt !== null && b.nextFiringAt !== null)
      return a.nextFiringAt.localeCompare(b.nextFiringAt);

    if (a.nextFiringAt !== null || b.nextFiringAt !== null) return a.nextFiringAt === null ? 1 : -1;

    return b.createdAt.localeCompare(a.createdAt);
  });
