/**
 * A Host's Schedules (ADR 0145) as its feed carries them: the Snapshot's list (or, until the
 * Snapshot has one, a `schedules.list` seed), then the nine `Schedule*` events folded in order.
 */
import {
  type DomainEvent,
  type EventEnvelope,
  type Schedule,
  type ScheduleFiring,
  ScheduleFiringOutcome,
  type ScheduleList,
  type Sequence,
} from "@polaris/protocol";
import { Match } from "effect";
import type { Plain } from "./plain.ts";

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

const firing = (
  event: { readonly scheduledFor: ScheduleFiring["scheduledFor"]; readonly missed?: number },
  at: EventEnvelope["occurredAt"],
  manual: boolean,
  outcome: ScheduleFiring["outcome"]
): ScheduleFiring => ({
  scheduledFor: event.scheduledFor,
  at,
  manual,
  missed: event.missed ?? 0,
  outcome,
});

/** A one-off that fired, or a repeat with nothing further due, is done unless it was paused. */
const afterFiring = (schedule: ScheduleData, nextFiringAt: Schedule["nextFiringAt"]) =>
  schedule.state === "active" && nextFiringAt === null ? "done" : schedule.state;

/** The handoffs left once the firing for `scheduledFor` has an outcome. */
const settled = (
  schedule: ScheduleData,
  scheduledFor: string,
  manual: boolean
): ScheduleData["pending"] =>
  schedule.pending.filter((h) => h.scheduledFor !== scheduledFor || h.manual !== manual);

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
    ScheduleChanged: ({ schedule }) => new Map(schedules).set(schedule.id, schedule),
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
        nextFiringAt,
        pending: [...settled(schedule, handoff.scheduledFor, handoff.manual), handoff],
      })),
    ScheduleFired: (fired) =>
      patch(schedules, fired.scheduleId, (schedule) => ({
        pending: settled(schedule, fired.scheduledFor, fired.manual),
        nextFiringAt: fired.nextFiringAt,
        state: afterFiring(schedule, fired.nextFiringAt),
        consecutiveFailures: 0,
        lastFiring: firing(
          fired,
          at,
          fired.manual,
          ScheduleFiringOutcome.cases.Fired.make({
            sessionId: fired.sessionId,
            turnId: fired.turnId,
          })
        ),
      })),
    ScheduleSkipped: (skipped) =>
      patch(schedules, skipped.scheduleId, (schedule) => ({
        pending: settled(schedule, skipped.scheduledFor, false),
        nextFiringAt: skipped.nextFiringAt,
        state: afterFiring(schedule, skipped.nextFiringAt),
        lastFiring: firing(
          skipped,
          at,
          false,
          ScheduleFiringOutcome.cases.Skipped.make({ reason: skipped.reason })
        ),
      })),
    ScheduleFailed: (failed) =>
      patch(schedules, failed.scheduleId, (schedule) => ({
        pending: settled(schedule, failed.scheduledFor, failed.manual),
        nextFiringAt: failed.nextFiringAt,
        state: afterFiring(schedule, failed.nextFiringAt),
        consecutiveFailures: failed.consecutiveFailures,
        lastFiring: firing(
          failed,
          at,
          failed.manual,
          ScheduleFiringOutcome.cases.Failed.make({ reason: failed.reason, detail: failed.detail })
        ),
      })),
  });

/**
 * A `schedules.list` seed, for a Snapshot that carries no Schedules (a Daemon before D1's
 * snapshot field). It holds only when the model has folded nothing past the list; null otherwise.
 */
export const seededSchedules = (
  model: { readonly sequence: Sequence },
  list: Plain<ScheduleList>
): HostSchedules | null =>
  list.sequence >= model.sequence ? schedulesFromSnapshot(list.schedules) : null;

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
