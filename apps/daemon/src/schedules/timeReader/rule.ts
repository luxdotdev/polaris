/** Checks a rule against now and the 5-minute floor, and finds its next firing. */
import {
  SCHEDULE_MIN_INTERVAL_MINUTES,
  type ScheduleRule,
  type ScheduleTimeZone,
  type Timestamp,
} from "@polaris/protocol";
import { Cron, DateTime, Match, Option, Result } from "effect";

/** The next firing, or why there is none: `past` is a one-off at or before now, or a cron that never matches again. */
export type RuleCheck = { readonly next: Timestamp } | "past" | "too-often";

const all = (set: ReadonlySet<number>, from: number, to: number) =>
  set.size === 0
    ? Array.from({ length: to - from + 1 }, (_, i) => from + i)
    : [...set].sort((a, b) => a - b);

/**
 * True when two firings can come less than the floor apart: two minutes of an hour that close,
 * or the last minute of an hour and the first of the next when both hours match.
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

export const checkRule = (rule: ScheduleRule, zone: ScheduleTimeZone, now: Timestamp): RuleCheck =>
  Match.value(rule).pipe(
    Match.tagsExhaustive({
      Once: ({ at }): RuleCheck => (Date.parse(at) > Date.parse(now) ? { next: at } : "past"),
      Cron: ({ expression }): RuleCheck => {
        const parsed = Cron.parse(expression, zone);

        if (Result.isFailure(parsed)) return "past";

        if (firesTooOften(parsed.success)) return "too-often";

        return Option.match(cronNext(parsed.success, new Date(now)), {
          onNone: (): RuleCheck => "past",
          onSome: (next): RuleCheck => ({ next: next.toISOString() }),
        });
      },
    })
  );

/** A wall-clock time in `zone` as an instant; none for a date that doesn't exist. */
export const wallClock = (
  zone: ScheduleTimeZone,
  parts: { year: number; month: number; day: number; hour: number; minute: number }
): Option.Option<Timestamp> => {
  const valid =
    parts.month >= 1 &&
    parts.month <= 12 &&
    parts.day >= 1 &&
    parts.day <= new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate() &&
    parts.hour >= 0 &&
    parts.hour <= 23 &&
    parts.minute >= 0 &&
    parts.minute <= 59;

  if (!valid) return Option.none();

  return DateTime.makeZoned(
    { ...parts, second: 0, millisecond: 0 },
    { timeZone: zone, adjustForTimeZone: true }
  ).pipe(Option.map(DateTime.formatIso));
};

/** `now` as wall-clock parts in `zone`, weekday 0 for Sunday. */
export const partsIn = (zone: ScheduleTimeZone, at: Timestamp) =>
  DateTime.toParts(DateTime.makeZonedUnsafe(at, { timeZone: zone }));
