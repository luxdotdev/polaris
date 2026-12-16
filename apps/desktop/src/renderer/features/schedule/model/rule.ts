/**
 * A Schedule's rule in words (DESIGN.md, New schedule): the list's short label ("Weekdays 9:00"),
 * the "Runs…" sentence's phrase ("every weekday at 9:00") and the When reading ("Weekdays at
 * 9:00"). The Daemon stores only the rule, so a Client reads every saved one back itself.
 */
import type { ScheduleRule } from "@polaris/protocol";
import { Cron, Match, Result } from "effect";

/** One rule read three ways. */
export interface RuleWords {
  /** The list and the sidebar: "Weekdays 9:00", "Tomorrow 9:00". */
  readonly label: string;
  /** In "Runs … on This Mac": "every weekday at 9:00", "tomorrow at 9:00". */
  readonly phrase: string;
  /** The When popover's reading: "Weekdays at 9:00". */
  readonly reading: string;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "9:00", "17:30": a 24-hour clock, the hour unpadded, as in Paper SC2. */
export const clock = (hour: number, minute: number) => `${hour}:${String(minute).padStart(2, "0")}`;

/** "Monday and Wednesday", "Monday, Tuesday and Friday". */
const joined = (words: ReadonlyArray<string>) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

const ordinal = (day: number) => {
  const tens = day % 100;

  if (tens >= 11 && tens <= 13) return `${day}th`;

  return `${day}${["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
};

const onDays = (weekdays: ReadonlyArray<number>, at: string): RuleWords => {
  const key = weekdays.join(",");

  if (weekdays.length === 0 || weekdays.length === 7)
    return { label: `Daily ${at}`, phrase: `every day at ${at}`, reading: `Every day at ${at}` };

  if (key === "1,2,3,4,5")
    return {
      label: `Weekdays ${at}`,
      phrase: `every weekday at ${at}`,
      reading: `Weekdays at ${at}`,
    };

  if (key === "0,6")
    return {
      label: `Weekends ${at}`,
      phrase: `on weekends at ${at}`,
      reading: `Weekends at ${at}`,
    };
  const names = weekdays.map((d) => DAYS[d] ?? "");

  if (weekdays.length === 1)
    return {
      label: `${names[0]}s ${at}`,
      phrase: `every ${names[0]} at ${at}`,
      reading: `${names[0]}s at ${at}`,
    };

  return {
    label: `${weekdays.map((d) => SHORT_DAYS[d] ?? "").join(", ")} ${at}`,
    phrase: `every ${joined(names)} at ${at}`,
    reading: `${joined(names.map((n) => `${n}s`))} at ${at}`,
  };
};

/** Every N minutes when the minutes run 0, N, 2N… round the hour; null otherwise. */
const minuteStep = (minutes: ReadonlyArray<number>) => {
  const step = minutes[1] ?? 0;

  if (minutes.length < 2 || minutes[0] !== 0 || 60 % step !== 0) return null;

  return minutes.every((m, i) => m === i * step) && minutes.length === 60 / step ? step : null;
};

const raw = (expression: string): RuleWords => ({
  label: expression,
  phrase: `on the rule ${expression}`,
  reading: expression,
});

const sorted = (values: Iterable<number>) => [...values].sort((a, b) => a - b);

const everyFewMinutes = (step: number): RuleWords => ({
  label: `Every ${step} min`,
  phrase: `every ${step} minutes`,
  reading: `Every ${step} minutes`,
});

const hourly = (minute: number): RuleWords => {
  const at = `:${String(minute).padStart(2, "0")}`;

  return {
    label: `Hourly at ${at}`,
    phrase: `every hour at ${at}`,
    reading: `Every hour at ${at}`,
  };
};

const monthly = (day: number, at: string): RuleWords => ({
  label: `Monthly ${ordinal(day)} ${at}`,
  phrase: `on the ${ordinal(day)} of every month at ${at}`,
  reading: `The ${ordinal(day)} of every month at ${at}`,
});

/** The cron's words; a shape these don't name reads as the expression itself. */
export const cronWords = (expression: string): RuleWords => {
  const parsed = Cron.parse(expression);

  if (Result.isFailure(parsed)) return raw(expression);
  const cron = parsed.success;
  const minutes = sorted(cron.minutes);
  const hours = sorted(cron.hours);
  const days = sorted(cron.days);

  if (cron.months.size > 0) return raw(expression);

  if (hours.length === 0 && days.length === 0 && cron.weekdays.size === 0) {
    if (minutes.length === 1) return hourly(minutes[0] ?? 0);
    const step = minuteStep(minutes);

    return step === null ? raw(expression) : everyFewMinutes(step);
  }

  if (minutes.length !== 1 || hours.length !== 1) return raw(expression);
  const at = clock(hours[0] ?? 0, minutes[0] ?? 0);

  if (days.length === 0) return onDays(sorted(cron.weekdays), at);

  return days.length === 1 && cron.weekdays.size === 0
    ? monthly(days[0] ?? 1, at)
    : raw(expression);
};

/** `at` on the wall clock of `zone` (Temporal: Electron 44's renderer and Bun both have it). */
export const zonedIn = (at: Date, zone: string) =>
  Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(zone);

/** "today", "tomorrow" or "Dec 13", as `at` falls in `zone` seen from `now`. */
export const dayWord = (at: Date, zone: string, now: Date) => {
  const day = zonedIn(at, zone).toPlainDate();
  const today = zonedIn(now, zone).toPlainDate();

  if (day.equals(today)) return "today";

  if (day.equals(today.add({ days: 1 }))) return "tomorrow";

  return day.toLocaleString("en-US", { month: "short", day: "numeric" });
};

/** "9:00" for `at` on the wall clock of `zone`. */
export const clockIn = (at: Date, zone: string) => {
  const wall = zonedIn(at, zone);

  return clock(wall.hour, wall.minute);
};

/** "today at 15:00", "tomorrow at 9:00", "Dec 13 at 9:00". */
export const whenWords = (at: Date, zone: string, now: Date) =>
  `${dayWord(at, zone, now)} at ${clockIn(at, zone)}`;

const onceWords = (at: Date, zone: string, now: Date): RuleWords => {
  const day = dayWord(at, zone, now);
  const time = clockIn(at, zone);
  const named = day === "today" || day === "tomorrow";

  return {
    label: `${capitalized(day)} ${time}`,
    phrase: named ? `${day} at ${time}` : `on ${day} at ${time}`,
    reading: `${capitalized(day)} at ${time}`,
  };
};

/** The rule in words, its wall-clock times read in `zone`. */
export const ruleWords = (rule: ScheduleRule, zone: string, now: Date): RuleWords =>
  Match.valueTags(rule, {
    Once: ({ at }) => onceWords(new Date(at), zone, now),
    Cron: ({ expression }) => cronWords(expression),
  });

/** "New York time": the zone's city, for a reading that names where its clock is. */
export const zoneWords = (zone: string) =>
  `${(zone.split("/").at(-1) ?? zone).replaceAll("_", " ")} time`;
