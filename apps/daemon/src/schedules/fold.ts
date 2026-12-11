/**
 * The Host's Schedules folded from their events (ADR 0145). Every event that moves the next
 * firing carries it, so the fold never reads a rule and replays the same on every start.
 */
import {
  Schedule,
  type ScheduleFiringOutcome,
  type ScheduleId,
  ScheduleFiringOutcome as Outcome,
  type Timestamp,
} from "@polaris/protocol";
import { Match } from "effect";
import type { ReadModel } from "../store/model.ts";
import type { ScheduleEvent } from "./eventTags.ts";

/** Active, paused and done Schedules by id; `made` numbers the next short id (`s<made + 1>`). */
export interface ScheduleBook {
  readonly schedules: ReadonlyMap<ScheduleId, Schedule>;
  readonly made: number;
}

export const emptySchedules: ScheduleBook = { schedules: new Map(), made: 0 };

type Fields = ConstructorParameters<typeof Schedule>[0];

/** A copy of `schedule` with `patch` applied. */
export const patchSchedule = (schedule: Schedule, patch: Partial<Fields>): Schedule =>
  new Schedule({
    id: schedule.id,
    shortId: schedule.shortId,
    workspaceId: schedule.workspaceId,
    message: schedule.message,
    rule: schedule.rule,
    zone: schedule.zone,
    graceSeconds: schedule.graceSeconds,
    endsAt: schedule.endsAt,
    target: schedule.target,
    creator: schedule.creator,
    chain: schedule.chain,
    authority: schedule.authority,
    state: schedule.state,
    pauseReason: schedule.pauseReason,
    nextFiringAt: schedule.nextFiringAt,
    lastFiring: schedule.lastFiring,
    consecutiveFailures: schedule.consecutiveFailures,
    createdAt: schedule.createdAt,
    pending: schedule.pending,
    ...patch,
  });

const put = (book: ScheduleBook, schedule: Schedule, made = book.made): ScheduleBook => {
  const schedules = new Map(book.schedules);
  schedules.set(schedule.id, schedule);

  return { schedules, made };
};

const patch = (
  book: ScheduleBook,
  id: ScheduleId,
  change: (schedule: Schedule) => Partial<Fields>
): ScheduleBook => {
  const before = book.schedules.get(id);

  return before === undefined ? book : put(book, patchSchedule(before, change(before)));
};

interface Occurrence {
  readonly scheduleId: ScheduleId;
  readonly scheduledFor: Timestamp;
  readonly manual: boolean;
  readonly missed: number;
  readonly nextFiringAt: Timestamp | null;
}

/**
 * A rule's own firing with nothing after it leaves an active Schedule done; "run now" never does.
 * Its outcome settles the occurrence's handoff, if it had one.
 */
const occurred =
  (event: Occurrence, at: Timestamp, outcome: ScheduleFiringOutcome, failures?: number) =>
  (before: Schedule): Partial<Fields> => ({
    pending: before.pending.filter(
      (h) => h.scheduledFor !== event.scheduledFor || h.manual !== event.manual
    ),
    lastFiring: {
      scheduledFor: event.scheduledFor,
      at,
      manual: event.manual,
      missed: event.missed,
      outcome,
    },
    nextFiringAt: event.nextFiringAt,
    consecutiveFailures: failures ?? before.consecutiveFailures,
    state:
      before.state === "active" && !event.manual && event.nextFiringAt === null
        ? "done"
        : before.state,
  });

const cancelled = (book: ScheduleBook, id: ScheduleId): ScheduleBook => {
  if (!book.schedules.has(id)) return book;
  const schedules = new Map(book.schedules);
  schedules.delete(id);

  return { schedules, made: book.made };
};

/** `book` after `event`, committed at `at`. */
export const foldSchedule = (book: ScheduleBook, event: ScheduleEvent, at: Timestamp) =>
  Match.valueTags(event, {
    ScheduleCreated: ({ schedule }) => put(book, schedule, book.made + 1),
    ScheduleChanged: ({ schedule }) => put(book, schedule),
    SchedulePaused: ({ scheduleId, reason }) =>
      patch(book, scheduleId, () => ({ state: "paused", pauseReason: reason, nextFiringAt: null })),
    ScheduleResumed: ({ scheduleId, nextFiringAt }) =>
      patch(book, scheduleId, () => ({
        state: "active",
        pauseReason: null,
        consecutiveFailures: 0,
        nextFiringAt,
      })),
    ScheduleCancelled: ({ scheduleId }) => cancelled(book, scheduleId),
    ScheduleHandedOff: ({ scheduleId, handoff, nextFiringAt }) =>
      patch(book, scheduleId, (before) => ({
        pending: [
          ...before.pending.filter(
            (h) => h.scheduledFor !== handoff.scheduledFor || h.manual !== handoff.manual
          ),
          handoff,
        ],
        nextFiringAt,
      })),
    ScheduleFired: (e) =>
      patch(
        book,
        e.scheduleId,
        occurred(e, at, Outcome.cases.Fired.make({ sessionId: e.sessionId, turnId: e.turnId }), 0)
      ),
    ScheduleSkipped: (e) =>
      patch(
        book,
        e.scheduleId,
        occurred({ ...e, manual: false }, at, Outcome.cases.Skipped.make({ reason: e.reason }))
      ),
    ScheduleFailed: (e) =>
      patch(
        book,
        e.scheduleId,
        occurred(
          { ...e, missed: 0 },
          at,
          Outcome.cases.Failed.make({ reason: e.reason, detail: e.detail }),
          e.consecutiveFailures
        )
      ),
  });

/** The read model's fold of one Schedule event. */
export const scheduleReducer =
  (event: ScheduleEvent) =>
  ({ model, at }: { readonly model: ReadModel; readonly at: Timestamp }): ReadModel => ({
    ...model,
    schedules: foldSchedule(model.schedules ?? emptySchedules, event, at),
  });

/** The Schedule an event is about. */
export const scheduleIdOf = (event: ScheduleEvent): ScheduleId =>
  Match.valueTags(event, {
    ScheduleCreated: ({ schedule }) => schedule.id,
    ScheduleChanged: ({ schedule }) => schedule.id,
    SchedulePaused: (e) => e.scheduleId,
    ScheduleResumed: (e) => e.scheduleId,
    ScheduleCancelled: (e) => e.scheduleId,
    ScheduleHandedOff: (e) => e.scheduleId,
    ScheduleFired: (e) => e.scheduleId,
    ScheduleSkipped: (e) => e.scheduleId,
    ScheduleFailed: (e) => e.scheduleId,
  });
