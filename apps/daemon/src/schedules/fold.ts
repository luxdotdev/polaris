/**
 * The Host's Schedules folded from their events (ADR 0145). Every event that moves the next
 * firing carries it, so the fold never reads a rule and replays the same on every start.
 */
import {
  Schedule,
  carryScheduleAutomaticAt,
  normalizedPick,
  type ScheduleFiringOutcome,
  type ScheduleId,
  sameScheduleFiring,
  settleScheduleFiring,
  ScheduleFiringOutcome as Outcome,
  ScheduleTarget,
  type Timestamp,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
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
export const patchSchedule = (schedule: Fields, patch: Partial<Fields>): Schedule =>
  new Schedule({ ...schedule, ...patch });

/** `target` with a retired Daybreak Blue id mapped forward; the same object when it has none. */
export const forwardTarget = (target: ScheduleTarget): ScheduleTarget => {
  if (!Predicate.isTagged(target, "NewSession")) return target;
  const start = normalizedPick(target.start);

  return start === target.start ? target : ScheduleTarget.cases.NewSession.make({ start });
};

/** A Schedule as an older Daemon saved it, its retired Daybreak id mapped forward (ADR 0147). */
export const replayedSchedule = (schedule: Schedule): Schedule => {
  const target = forwardTarget(schedule.target);

  return target === schedule.target ? schedule : patchSchedule(schedule, { target });
};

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

const occurred =
  (
    event: Extract<
      ScheduleEvent,
      { readonly _tag: "ScheduleFired" | "ScheduleFailed" | "ScheduleSkipped" }
    >,
    at: Timestamp,
    outcome: ScheduleFiringOutcome,
    failures?: number
  ) =>
  (schedule: Schedule) =>
    settleScheduleFiring(schedule, event, at, outcome, failures);

const cancelled = (book: ScheduleBook, id: ScheduleId): ScheduleBook => {
  if (!book.schedules.has(id)) return book;
  const schedules = new Map(book.schedules);
  schedules.delete(id);

  return { schedules, made: book.made };
};

/** `book` after `event`, committed at `at`. */
export const foldSchedule = (book: ScheduleBook, event: ScheduleEvent, at: Timestamp) =>
  Match.valueTags(event, {
    ScheduleCreated: ({ schedule }) => put(book, replayedSchedule(schedule), book.made + 1),
    ScheduleChanged: ({ schedule }) =>
      put(
        book,
        patchSchedule(
          replayedSchedule(schedule),
          carryScheduleAutomaticAt(book.schedules.get(schedule.id), schedule)
        )
      ),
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
        pending: [...before.pending.filter((h) => !sameScheduleFiring(h, handoff)), handoff],
        nextFiringAt: handoff.manual ? before.nextFiringAt : nextFiringAt,
      })),
    ScheduleFired: (e) =>
      patch(
        book,
        e.scheduleId,
        occurred(e, at, Outcome.cases.Fired.make({ sessionId: e.sessionId, turnId: e.turnId }), 0)
      ),
    ScheduleSkipped: (e) =>
      patch(book, e.scheduleId, occurred(e, at, Outcome.cases.Skipped.make({ reason: e.reason }))),
    ScheduleFailed: (e) =>
      patch(
        book,
        e.scheduleId,
        occurred(
          e,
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
