/// <reference lib="esnext.temporal" />
/** Checks a rule against now and the 5-minute floor, and finds its next firing. */
import {
  SCHEDULE_MIN_INTERVAL_MINUTES,
  type ScheduleRule,
  type ScheduleTimeZone,
  type Timestamp,
} from "@polaris/protocol";
import { Cron, Match, Option, Result } from "effect";

/** The next firing, or why there is none: `past` is a one-off at or before now, or a cron that never matches again. */
export type RuleCheck = { readonly next: Timestamp } | "past" | "too-often";

const all = (set: ReadonlySet<number>, from: number, to: number) =>
  set.size === 0
    ? Array.from({ length: to - from + 1 }, (_, i) => from + i)
    : [...set].sort((a, b) => a - b);

/**
 * True when two firings can come less than the floor apart on the wall clock: two minutes of an
 * hour that close, or the last minute of an hour and the first of the next when both hours match.
 */
export const firesTooOften = (cron: Cron.Cron): boolean => {
  const minutes = all(cron.minutes, 0, 59);
  const hours = new Set(all(cron.hours, 0, 23));
  const floor = SCHEDULE_MIN_INTERVAL_MINUTES;

  if (minutes.some((minute, i) => i > 0 && minute - minutes[i - 1]! < floor)) return true;
  const wrap = 60 - minutes.at(-1)! + minutes[0]!;

  // 23:59 then 00:00 counts too, though the next day may not match: refused on the safe side.
  return wrap < floor && [...hours].some((hour) => hours.has((hour + 1) % 24));
};

/** The cron's next match after `now`, or none when it never matches again (Feb 30). */
const cronNext = (cron: Cron.Cron, now: Date): Option.Option<Date> => {
  try {
    return Option.some(Cron.next(cron, now));
  } catch {
    return Option.none();
  }
};

const FLOOR = Temporal.Duration.from({ minutes: SCHEDULE_MIN_INTERVAL_MINUTES });

/** Offset transitions are looked for this far ahead; zones change theirs at most a few times a year. */
const HORIZON = Temporal.Duration.from({ hours: 2 * 366 * 24 });

/** Firings are compared from this long before a transition to this long after it. */
const AROUND = Temporal.Duration.from({ hours: 3 });

const instantOf = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

/** The zone's offset transitions from `from` to the horizon, as instants. */
const transitions = (zone: ScheduleTimeZone, from: Temporal.Instant) => {
  const until = from.add(HORIZON);
  const found: Array<Temporal.Instant> = [];
  let at = from.toZonedDateTimeISO(zone).getTimeZoneTransition("next");

  while (at !== null && Temporal.Instant.compare(at.toInstant(), until) < 0) {
    found.push(at.toInstant());
    at = at.getTimeZoneTransition("next");
  }

  return found;
};

/** Two consecutive firings around `transition` less than the floor apart in elapsed time. */
const tooCloseAround = (cron: Cron.Cron, transition: Temporal.Instant) => {
  const end = transition.add(AROUND);
  let previous = cronNext(cron, new Date(transition.subtract(AROUND).epochMilliseconds));

  while (Option.isSome(previous)) {
    const last = instantOf(previous.value);

    if (Temporal.Instant.compare(last, end) > 0) return false;
    const next = cronNext(cron, previous.value);

    if (Option.isNone(next)) return false;

    if (Temporal.Duration.compare(last.until(instantOf(next.value)), FLOOR) < 0) return true;
    previous = next;
  }

  return false;
};

/**
 * True when two firings of `cron`, read in `zone`, can come less than the floor apart in elapsed
 * time: on the wall clock, or across an offset transition (New York's 01:59 EST then 03:00 EDT).
 */
export const cronTooOften = (cron: Cron.Cron, zone: ScheduleTimeZone, from: Date): boolean =>
  firesTooOften(cron) ||
  transitions(zone, instantOf(from)).some((transition) => tooCloseAround(cron, transition));

export const checkRule = (rule: ScheduleRule, zone: ScheduleTimeZone, now: Timestamp): RuleCheck =>
  Match.value(rule).pipe(
    Match.tagsExhaustive({
      Once: ({ at }): RuleCheck => (Date.parse(at) > Date.parse(now) ? { next: at } : "past"),
      Cron: ({ expression }): RuleCheck => {
        const parsed = Cron.parse(expression, zone);

        if (Result.isFailure(parsed)) return "past";

        if (cronTooOften(parsed.success, zone, new Date(now))) return "too-often";

        return Option.match(cronNext(parsed.success, new Date(now)), {
          onNone: (): RuleCheck => "past",
          onSome: (next): RuleCheck => ({ next: next.toISOString() }),
        });
      },
    })
  );

export interface WallClockParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

/**
 * A wall-clock time in `zone` as an instant; none for a date that doesn't exist (Feb 30) or a
 * local time the zone skips or repeats at an offset change.
 */
export const wallClock = (
  zone: ScheduleTimeZone,
  parts: WallClockParts
): Option.Option<Timestamp> => {
  try {
    const local = Temporal.PlainDateTime.from(parts, { overflow: "reject" });

    const instant = local.toZonedDateTime(zone, { disambiguation: "reject" }).toInstant();

    return Option.some(new Date(instant.epochMilliseconds).toISOString());
  } catch {
    return Option.none();
  }
};

/** `at` on `zone`'s wall clock. */
export const zonedIn = (zone: ScheduleTimeZone, at: Timestamp) =>
  Temporal.Instant.from(at).toZonedDateTimeISO(zone);

/** `now` as wall-clock parts in `zone`, weekday 0 for Sunday. */
export const partsIn = (zone: ScheduleTimeZone, at: Timestamp) => {
  const local = zonedIn(zone, at);

  return {
    year: local.year,
    month: local.month,
    day: local.day,
    hour: local.hour,
    minute: local.minute,
    weekDay: local.dayOfWeek % 7,
  };
};

/** The calendar date one day after `now`'s in `zone`: one local day, whatever its length. */
export const tomorrowIn = (zone: ScheduleTimeZone, now: Timestamp) =>
  zonedIn(zone, now).add({ days: 1 }).toPlainDate();
