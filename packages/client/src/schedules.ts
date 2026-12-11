/**
 * Schedules on a Client (ENG-1512, ADR 0145): `schedules.list`, then the Host stream's
 * `Schedule*` events folded onto it, so a Client keeps every Schedule current without a watch RPC.
 */
import {
  type DomainEvent,
  type EventEnvelope,
  type HostStreamItem,
  Schedule,
  ScheduleFiringOutcome,
  SCHEDULE_EVENT_TAGS,
  type ScheduleFiring,
  type ScheduleId,
  type ScheduleList,
  SCHEDULES_CAPABILITY,
  type Sequence,
} from "@polaris/protocol";
import { Effect, Match, Predicate, Stream } from "effect";
import type { HostConnection, LiveSession } from "./HostConnection.ts";

/** The Schedules one Host has, current to `sequence`. */
export interface ScheduleBook {
  readonly sequence: Sequence;
  readonly schedules: ReadonlyMap<ScheduleId, Schedule>;
}

export const scheduleBook = (list: ScheduleList): ScheduleBook => ({
  sequence: list.sequence,
  schedules: new Map(list.schedules.map((schedule) => [schedule.id, schedule])),
});

type ScheduleEvent = Extract<DomainEvent, { readonly _tag: `Schedule${string}` }>;

const SCHEDULE_TAGS: ReadonlySet<string> = new Set(SCHEDULE_EVENT_TAGS);

const isScheduleEvent = (event: DomainEvent): event is ScheduleEvent =>
  SCHEDULE_TAGS.has(event._tag);

/** The Schedule with some fields changed; a missing one stays missing. */
const patch = (
  book: ScheduleBook,
  id: ScheduleId,
  change: (schedule: Schedule) => Partial<Schedule>
): ReadonlyMap<ScheduleId, Schedule> => {
  const schedule = book.schedules.get(id);

  if (schedule === undefined) return book.schedules;

  const next = new Schedule({ ...fieldsOf(schedule), ...change(schedule) });

  return new Map(book.schedules).set(id, next);
};

const SCHEDULE_KEYS = Object.keys(Schedule.fields);

/** A Schedule's own fields as a plain object, to build a changed copy from. */
const fieldsOf = (schedule: Schedule) =>
  // SAFETY: SCHEDULE_KEYS are exactly the class's fields, each read from the instance.
  Object.fromEntries(
    SCHEDULE_KEYS.map((key) => [key, schedule[key as keyof Schedule]])
  ) as ConstructorParameters<typeof Schedule>[0];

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
const afterFiring = (schedule: Schedule, nextFiringAt: Schedule["nextFiringAt"]) =>
  schedule.state === "active" && nextFiringAt === null ? "done" : schedule.state;

const fold = (book: ScheduleBook, event: ScheduleEvent, at: EventEnvelope["occurredAt"]) =>
  Match.valueTags(event, {
    ScheduleCreated: ({ schedule }) => new Map(book.schedules).set(schedule.id, schedule),
    ScheduleChanged: ({ schedule }) => new Map(book.schedules).set(schedule.id, schedule),
    SchedulePaused: ({ scheduleId, reason }) =>
      patch(book, scheduleId, () => ({ state: "paused", pauseReason: reason, nextFiringAt: null })),
    ScheduleResumed: ({ scheduleId, nextFiringAt }) =>
      patch(book, scheduleId, () => ({
        state: "active",
        pauseReason: null,
        nextFiringAt,
        consecutiveFailures: 0,
      })),
    ScheduleCancelled: ({ scheduleId }) => {
      const next = new Map(book.schedules);

      next.delete(scheduleId);

      return next;
    },
    ScheduleFired: (fired) =>
      patch(book, fired.scheduleId, (schedule) => ({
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
      patch(book, skipped.scheduleId, (schedule) => ({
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
      patch(book, failed.scheduleId, (schedule) => ({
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
 * One Host-stream event onto the book. Events at or before the book's sequence are already in
 * it, and anything but a `Schedule*` event leaves it as it was.
 */
export const applyScheduleEvent = (book: ScheduleBook, envelope: EventEnvelope): ScheduleBook => {
  if (envelope.sequence <= book.sequence || !isScheduleEvent(envelope.event)) return book;

  return {
    sequence: envelope.sequence,
    schedules: fold(book, envelope.event, envelope.occurredAt),
  };
};

/** The book's Schedules, soonest next firing first; paused and done ones last, newest first. */
export const scheduleOrder = (book: ScheduleBook): ReadonlyArray<Schedule> =>
  [...book.schedules.values()].sort((a, b) => {
    if (a.nextFiringAt !== null && b.nextFiringAt !== null)
      return a.nextFiringAt.localeCompare(b.nextFiringAt);

    if (a.nextFiringAt !== null || b.nextFiringAt !== null) return a.nextFiringAt === null ? 1 : -1;

    return b.createdAt.localeCompare(a.createdAt);
  });

/** Any tagged failure: NotGranted, Unsupported, a lost connection. */
type Refusal = { readonly _tag: string; readonly message: string };

/** What watching reads of a connection: its live session and the resumable Host stream. */
export type SchedulesConnection = Pick<HostConnection, "subscribeHost"> & {
  readonly session: Effect.Effect<
    Pick<LiveSession, "capabilities"> & {
      readonly client: {
        readonly "schedules.list": (payload: {
          readonly workspaceId?: ScheduleList["schedules"][number]["workspaceId"];
        }) => Effect.Effect<ScheduleList, Refusal>;
      };
    },
    Refusal
  >;
};

export type WatchSchedulesError = Refusal;

export const supportsSchedules = (session: Pick<LiveSession, "capabilities">): boolean =>
  session.capabilities.includes(SCHEDULES_CAPABILITY);

/**
 * Every Schedule on the Host the caller may see, then the whole list again on each change. Each
 * Snapshot (the first, and one after a gap) lists them again; the Host stream waits meanwhile,
 * so the events after the list are applied in order. On a Daemon without `schedules`, nothing.
 */
export const watchSchedules = (
  connection: SchedulesConnection
): Stream.Stream<ReadonlyArray<Schedule>, WatchSchedulesError> =>
  Stream.unwrap(
    Effect.map(connection.session, (session) => {
      if (!supportsSchedules(session)) return Stream.empty;
      let book: ScheduleBook | null = null;

      const step = (
        item: HostStreamItem
      ): Effect.Effect<ReadonlyArray<Schedule> | null, WatchSchedulesError> => {
        if (Predicate.isTagged(item, "Snapshot"))
          return Effect.map(session.client["schedules.list"]({}), (list) => {
            book = scheduleBook(list);

            return scheduleOrder(book);
          });

        if (!Predicate.isTagged(item, "Event") || book === null) return Effect.succeed(null);
        const next = applyScheduleEvent(book, item.envelope);

        if (next === book) return Effect.succeed(null);
        book = next;

        return Effect.succeed(scheduleOrder(next));
      };

      return connection.subscribeHost.pipe(
        Stream.mapEffect(step),
        Stream.filter(Predicate.isNotNull)
      );
    })
  );
