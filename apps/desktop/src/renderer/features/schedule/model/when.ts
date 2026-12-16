/**
 * The time a New schedule page has set (DESIGN.md, New schedule; Paper SC1's When popover): a
 * rule with its reading and next firing, from the words the Daemon read or from a preset.
 * Presets need no model, so they still work when no Harness can read words.
 */
import { type Schedule, ScheduleRule, type Timestamp } from "@polaris/protocol";
import { Cron, Match, Result } from "effect";
import { dayWord, ruleWords, zonedIn, zoneWords } from "./rule.ts";

export interface ScheduleWhen {
  readonly rule: ScheduleRule;
  readonly zone: string;
  /** The popover's whole line: "Sundays at 12:00 · next Dec 13 · New York time". */
  readonly reading: string;
  readonly nextFiringAt: Timestamp;
}

/** This Mac's time zone: the user's wall clock is what "9:00" means. */
export const localZone = () => Temporal.Now.timeZoneId();

/** The first time the cron names after `after`, in `zone`; null for an expression it can't read. */
export const cronNext = (expression: string, zone: string, after: Date): Date | null => {
  const parsed = Cron.parse(expression, zone);

  return Result.isSuccess(parsed) ? Cron.next(parsed.success, after) : null;
};

/** The line the Daemon's `schedules.readTime` writes, made here for presets and saved rules. */
export const readingLine = (rule: ScheduleRule, zone: string, next: Date, now: Date) => {
  const words = ruleWords(rule, zone, now).reading;

  const parts = Match.valueTags(rule, {
    Once: () => [words],
    Cron: () => [words, `next ${dayWord(next, zone, now)}`],
  });

  return [...parts, zoneWords(zone)].join(" · ");
};

const cronWhen = (expression: string, zone: string, now: Date): ScheduleWhen | null => {
  const next = cronNext(expression, zone, now);
  const rule = ScheduleRule.cases.Cron.make({ expression });

  return next === null
    ? null
    : { rule, zone, reading: readingLine(rule, zone, next, now), nextFiringAt: next.toISOString() };
};

const onceWhen = (at: Date, zone: string, now: Date): ScheduleWhen => {
  const rule = ScheduleRule.cases.Once.make({ at: at.toISOString() });

  return { rule, zone, reading: readingLine(rule, zone, at, now), nextFiringAt: rule.at };
};

/** The popover's presets, in Paper SC1's order. */
export const PRESETS = ["In 1 hour", "Tomorrow 9:00", "Weekdays 9:00", "Weekly"] as const;

export type Preset = (typeof PRESETS)[number];

const NINE = Temporal.PlainTime.from("09:00");

const dateOf = (at: Temporal.ZonedDateTime) => new Date(at.epochMilliseconds);

/** In 1 hour, to the minute; tomorrow at 9:00; weekdays at 9:00; this weekday each week at 9:00. */
export const presetWhen = (preset: Preset, zone: string, now: Date): ScheduleWhen | null => {
  const wall = zonedIn(now, zone);

  return Match.value(preset).pipe(
    Match.withReturnType<ScheduleWhen | null>(),
    Match.when("In 1 hour", () =>
      onceWhen(
        dateOf(wall.add({ hours: 1 }).round({ smallestUnit: "minute", roundingMode: "ceil" })),
        zone,
        now
      )
    ),
    Match.when("Tomorrow 9:00", () =>
      onceWhen(
        dateOf(
          wall.toPlainDate().add({ days: 1 }).toZonedDateTime({ timeZone: zone, plainTime: NINE })
        ),
        zone,
        now
      )
    ),
    Match.when("Weekdays 9:00", () => cronWhen("0 9 * * 1-5", zone, now)),
    // Temporal counts Monday 1 to Sunday 7; cron counts Sunday 0.
    Match.when("Weekly", () => cronWhen(`0 9 * * ${wall.dayOfWeek % 7}`, zone, now)),
    Match.exhaustive
  );
};

/** When a saved rule would fire next, for one that has nothing due (paused or done). */
const savedNext = (rule: ScheduleRule, zone: string, now: Date): Timestamp =>
  Match.valueTags(rule, {
    Once: ({ at }) => at,
    Cron: ({ expression }) => (cronNext(expression, zone, now) ?? now).toISOString(),
  });

/** A saved Schedule's time, read back for editing. */
export const scheduleWhen = (schedule: Schedule, now: Date): ScheduleWhen => {
  const next = schedule.nextFiringAt ?? savedNext(schedule.rule, schedule.zone, now);

  return {
    rule: schedule.rule,
    zone: schedule.zone,
    reading: readingLine(schedule.rule, schedule.zone, new Date(next), now),
    nextFiringAt: next,
  };
};
