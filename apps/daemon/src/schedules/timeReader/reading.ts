/**
 * The reading shown back before saving, written from the validated rule and never by the
 * model: "Sundays at 12:00 · next Dec 13 · New York time".
 */
import type { ScheduleRule, ScheduleTimeZone, Timestamp } from "@polaris/protocol";
import { Cron, Match } from "effect";
import { partsIn } from "./rule.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const pad = (n: number) => String(n).padStart(2, "0");

const clock = (hour: number, minute: number) => `${pad(hour)}:${pad(minute)}`;

const sorted = (set: ReadonlySet<number>) => [...set].sort((a, b) => a - b);

const list = (items: ReadonlyArray<string>) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const ordinal = (n: number) => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");

  return `${n}${suffix}`;
};

/** "America/New_York" → "New York time"; UTC and Etc zones keep their name. */
export const zoneLabel = (zone: ScheduleTimeZone) => {
  if (zone === "UTC" || zone === "Etc/UTC" || zone === "GMT") return "UTC";

  if (zone.startsWith("Etc/")) return zone.slice(4);

  return `${(zone.split("/").at(-1) ?? zone).replaceAll("_", " ")} time`;
};

const same = (a: { year: number; month: number; day: number }, b: typeof a) =>
  a.year === b.year && a.month === b.month && a.day === b.day;

/** "today", "tomorrow", "Dec 13", or "Dec 13, 2027" in another year; read in `zone`. */
const dayLabel = (zone: ScheduleTimeZone, at: Timestamp, now: Timestamp) => {
  const day = partsIn(zone, at);
  const today = partsIn(zone, now);
  const tomorrow = partsIn(zone, new Date(Date.parse(now) + 86_400_000).toISOString());

  if (same(day, today)) return "today";

  if (same(day, tomorrow)) return "tomorrow";
  const date = `${MONTHS[day.month - 1]} ${day.day}`;

  return day.year === today.year ? date : `${date}, ${day.year}`;
};

/** Which days: "Every day", "Weekdays", "Sundays", "On the 1st of each month"; null when none fits. */
const daysPhrase = (cron: Cron.Cron): string | null => {
  if (cron.months.size > 0) return null;
  const weekdays = sorted(cron.weekdays);

  if (cron.days.size === 0) {
    if (weekdays.length === 0) return "Every day";

    if (weekdays.join() === "1,2,3,4,5") return "Weekdays";

    if (weekdays.join() === "0,6") return "Weekends";

    return list(weekdays.map((d) => `${WEEKDAYS[d]}s`));
  }

  const days = sorted(cron.days);

  return weekdays.length === 0 && days.length === 1
    ? `On the ${ordinal(days[0]!)} of each month`
    : null;
};

/** `set` is every multiple of a step from 0 below `size`, the step more than 1. */
const stepOf = (set: ReadonlySet<number>, size: number): number | null => {
  const values = sorted(set);
  const step = values[1];

  if (values[0] !== 0 || step === undefined || step < 2 || size % step !== 0) return null;

  return values.length === size / step && values.every((v, i) => v === i * step) ? step : null;
};

/** How often within a day it fires, for rules that fire more than at set times. */
const frequencyPhrase = (cron: Cron.Cron): string | null => {
  const minuteStep = stepOf(cron.minutes, 60);

  if (cron.hours.size === 0 && minuteStep !== null) return `Every ${minuteStep} minutes`;

  if (cron.minutes.size !== 1) return null;
  const minute = sorted(cron.minutes)[0]!;
  const at = minute === 0 ? "" : ` at :${pad(minute)}`;

  if (cron.hours.size === 0) return `Every hour${at}`;
  const hourStep = stepOf(cron.hours, 24);

  return hourStep === null ? null : `Every ${hourStep} hours${at}`;
};

/** The rule in words: "Sundays at 12:00", "Every 15 minutes, weekdays"; else the cron itself. */
const cronWords = (expression: string, zone: ScheduleTimeZone) => {
  const cron = Cron.parseUnsafe(expression, zone);
  const days = daysPhrase(cron);

  const times =
    cron.minutes.size === 1 &&
    cron.hours.size >= 1 &&
    cron.hours.size <= 4 &&
    stepOf(cron.hours, 24) === null
      ? sorted(cron.hours).map((hour) => clock(hour, sorted(cron.minutes)[0]!))
      : null;

  if (days !== null && times !== null)
    return { words: `${days} at ${list(times)}`, daily: times.length === 1 };
  const frequency = frequencyPhrase(cron);

  if (days !== null && frequency !== null)
    return {
      words: days === "Every day" ? frequency : `${frequency}, ${days.toLowerCase()}`,
      daily: false,
    };

  return { words: `On the rule ${expression}`, daily: false };
};

/** The whole reading for a rule whose next firing is `next`, as of `now`. */
export const readingOf = (
  rule: ScheduleRule,
  zone: ScheduleTimeZone,
  next: Timestamp,
  now: Timestamp
): string => {
  const at = partsIn(zone, next);
  const when = `${dayLabel(zone, next, now)} at ${clock(at.hour, at.minute)}`;

  return Match.value(rule).pipe(
    Match.tagsExhaustive({
      Once: () => `${when.charAt(0).toUpperCase()}${when.slice(1)} · ${zoneLabel(zone)}`,
      Cron: ({ expression }) => {
        const { words, daily } = cronWords(expression, zone);
        const nextLabel = daily ? dayLabel(zone, next, now) : when;

        return `${words} · next ${nextLabel} · ${zoneLabel(zone)}`;
      },
    })
  );
};
