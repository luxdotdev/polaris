/**
 * Schedule trouble to push (ENG-1517, ADR 0145): a pause Polaris made, a time missed past its
 * grace, or a firing refused for its authority or the running limit, with the copy of the Desktop
 * App's banner (`features/schedule/model/alerts.ts`). The user's own pause stays quiet. The notifier
 * loads this once a Host has a Schedule to follow. Pure.
 */
import {
  type HostStreamItem,
  type Schedule,
  SCHEDULE_FAILURE_LIMIT,
  type ScheduleFiring,
  ScheduleFiringOutcome,
  type SchedulePauseReason,
  type Timestamp,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import { isScheduleEvent, type ScheduleEvent } from "../schedules/eventTags.ts";
import {
  emptySchedules,
  foldSchedule,
  type ScheduleBook,
  scheduleIdOf,
} from "../schedules/fold.ts";
import { cut, type PlanContext, type PlanState, type Push } from "./plan.ts";

type Snapshot = Extract<HostStreamItem, { readonly _tag: "Snapshot" }>;

interface Trouble {
  readonly title: string;
  /** What happened, without the Schedule's message. */
  readonly body: string;
  readonly schedule: Schedule;
}

const scheduleBook = (snapshot: Snapshot): ScheduleBook => ({
  schedules: new Map((snapshot.schedules ?? []).map((s) => [s.id, s])),
  made: 0,
});

const PAUSED: Readonly<Record<SchedulePauseReason, string | null>> = {
  requested: null,
  user: null,
  failures: `It couldn't start ${SCHEDULE_FAILURE_LIMIT} times in a row. Resume it once that's fixed.`,
  target: "Its session was archived or deleted, so there's nowhere to send it.",
  invalid: "Its time or grace period can't be worked out. Change its time, or cancel it.",
};

const REFUSED = {
  revoked: "The agent that made it no longer has the authority it was made with.",
  limit: "Too many agent sessions it started are still running.",
} as const;

/** "Dec 13 at 9:00" in the Schedule's zone. */
const dueWords = (scheduledFor: Timestamp, zone: string) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(scheduledFor));

  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";

  return `${part("month")} ${part("day")} at ${Number(part("hour"))}:${part("minute")}`;
};

const paused = (schedule: Schedule, reason: SchedulePauseReason): Trouble | null => {
  const body = PAUSED[reason];

  return body === null ? null : { title: "Schedule paused", body, schedule };
};

const unfired = (
  schedule: Schedule,
  outcome: ScheduleFiringOutcome,
  scheduledFor: Timestamp
): Trouble | null =>
  Match.valueTags(outcome, {
    Fired: () => null,
    Skipped: ({ reason }) =>
      reason === "missed"
        ? {
            title: "Schedule skipped",
            body: `It was due ${dueWords(scheduledFor, schedule.zone)} while the host was off or asleep, past its grace period.`,
            schedule,
          }
        : null,
    Failed: ({ reason }) =>
      reason === "revoked" || reason === "limit"
        ? { title: "Schedule refused", body: REFUSED[reason], schedule }
        : null,
  });

/** The trouble `event` left `schedule` in, which the user must hear of. */
const troubleOf = (schedule: Schedule, event: ScheduleEvent) =>
  Match.value(event).pipe(
    Match.withReturnType<Trouble | null>(),
    Match.tag("SchedulePaused", ({ reason }) => paused(schedule, reason)),
    Match.tag("ScheduleSkipped", ({ reason, scheduledFor }) =>
      unfired(schedule, ScheduleFiringOutcome.cases.Skipped.make({ reason }), scheduledFor)
    ),
    // The refusal that pauses it is told once, by the pause committed with it.
    Match.tag("ScheduleFailed", ({ reason, detail, scheduledFor, consecutiveFailures }) =>
      schedule.state === "active" && consecutiveFailures >= SCHEDULE_FAILURE_LIMIT
        ? null
        : unfired(
            schedule,
            ScheduleFiringOutcome.cases.Failed.make({ reason, detail }),
            scheduledFor
          )
    ),
    Match.orElse(() => null)
  );

/** A tap opens the session an own-session Schedule sends to; one that starts sessions names none. */
const troublePush = (
  { title, body, schedule }: Trouble,
  { sessions, workspaces }: PlanState,
  context: PlanContext
): Push => {
  const { target } = schedule;
  const workspace = workspaces.get(schedule.workspaceId);

  const sessionId =
    Predicate.isTagged(target, "OwnSession") && sessions.has(target.sessionId)
      ? target.sessionId
      : "";

  return {
    automatic: false,
    keep: true,
    need: { sessionId, requestId: null },
    message: {
      v: 1,
      kind: "notify",
      hostId: context.hostId,
      hostName: context.hostName,
      sessionId,
      requestId: null,
      category: null,
      title,
      subtitle: cut(
        workspace === undefined ? context.hostName : `${context.hostName} · ${workspace}`,
        160
      ),
      body: cut(`${body} “${schedule.message}”`, 600),
      at: new Date(context.now).toISOString(),
    },
  };
};

export interface PlannedSchedules {
  readonly book: ScheduleBook;
  readonly send: ReadonlyArray<Push>;
}

/** Applies one Host stream item, after `planItem` gave `plan`; only events after `Synchronized` push. */
export const planSchedules = (
  held: ScheduleBook | null,
  item: HostStreamItem,
  plan: PlanState,
  context: PlanContext
): PlannedSchedules => {
  if (Predicate.isTagged(item, "Snapshot")) return { book: scheduleBook(item), send: [] };
  const book = held ?? emptySchedules;

  if (!Predicate.isTagged(item, "Event") || !isScheduleEvent(item.envelope.event))
    return { book, send: [] };

  const { event, occurredAt } = item.envelope;
  const next = foldSchedule(book, event, occurredAt);
  const schedule = next.schedules.get(scheduleIdOf(event));
  const trouble = schedule === undefined ? null : troubleOf(schedule, event);

  return {
    book: next,
    send: trouble === null || !plan.synchronized ? [] : [troublePush(trouble, plan, context)],
  };
};

const recordedSince = (firing: ScheduleFiring | null, since: number): firing is ScheduleFiring =>
  firing !== null && Date.parse(firing.at) >= since;

/**
 * Trouble already in a Snapshot that was recorded since `since`: a Daemon settles what its Host
 * slept through as it starts, before anything follows its events.
 */
const troubleSince = (snapshot: Snapshot, since: number): ReadonlyArray<Trouble> =>
  (snapshot.schedules ?? []).flatMap((schedule) => {
    const last = schedule.lastFiring;

    if (!recordedSince(last, since)) return [];

    // A pause of Polaris's is recorded with the failed firing that caused it.
    const pause =
      schedule.pauseReason !== null && Predicate.isTagged(last.outcome, "Failed")
        ? paused(schedule, schedule.pauseReason)
        : null;

    const trouble = pause ?? unfired(schedule, last.outcome, last.scheduledFor);

    return trouble === null ? [] : [trouble];
  });

/** The Schedule trouble this Daemon recorded since `since`, before the notifier followed it. */
export const restoredTrouble = (
  snapshot: Snapshot,
  since: number,
  plan: PlanState,
  context: PlanContext
): ReadonlyArray<Push> =>
  troubleSince(snapshot, since).map((trouble) => troublePush(trouble, plan, context));
