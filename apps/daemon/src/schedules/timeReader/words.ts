/**
 * The common words read without a model: the When popover's presets ("in 1 hour",
 * "tomorrow 9:00", "weekdays 9:00", "weekly") and simple forms like "every sunday at noon".
 */
import { ScheduleRule, type ScheduleTimeZone, type Timestamp } from "@polaris/protocol";
import { Option } from "effect";
import { partsIn, wallClock } from "./rule.ts";

const DAY_NAMES = new Map(
  Object.entries({
    sun: 0,
    sunday: 0,
    mon: 1,
    monday: 1,
    tue: 2,
    tues: 2,
    tuesday: 2,
    wed: 3,
    wednesday: 3,
    thu: 4,
    thur: 4,
    thurs: 4,
    thursday: 4,
    fri: 5,
    friday: 5,
    sat: 6,
    saturday: 6,
  })
);

const UNIT_MINUTES = new Map(
  Object.entries({
    min: 1,
    minute: 1,
    hr: 60,
    hour: 60,
    day: 1440,
    week: 10_080,
  })
);

const TIME = String.raw`(noon|midnight|\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)`;

const AT = String.raw`(?:\s+at|,)?\s+`;

/** "9", "9:30", "9pm", "21:00", "noon" as hour and minute; null when it isn't a time. */
export const clockTime = (text: string): { hour: number; minute: number } | null => {
  if (text === "noon") return { hour: 12, minute: 0 };

  if (text === "midnight") return { hour: 0, minute: 0 };
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/.exec(text);

  if (match === null) return null;
  const [, h, m, half] = match;
  const minute = Number(m ?? 0);
  let hour = Number(h);

  if (minute > 59) return null;

  if (half === undefined) return hour <= 23 ? { hour, minute } : null;

  if (hour < 1 || hour > 12) return null;
  hour %= 12;

  return { hour: half.startsWith("p") ? hour + 12 : hour, minute };
};

const once = (at: Option.Option<Timestamp>) =>
  Option.map(at, (instant) => ScheduleRule.cases.Once.make({ at: instant }));

const cron = (expression: string) => ScheduleRule.cases.Cron.make({ expression });

/** "in 1 hour", "in an hour", "in half an hour", "in 10 minutes". */
const inForm = (text: string, now: Timestamp) => {
  const match = /^in\s+(half an|an?|one|\d+)\s+(min|minute|hr|hour|day|week)s?$/.exec(text);

  if (match === null) return Option.none();
  const [, count, unit] = match;
  const amount = count === "half an" ? 0.5 : /^\d+$/.test(count!) ? Number(count) : 1;
  const minutes = amount * (UNIT_MINUTES.get(unit!) ?? 0);

  if (minutes <= 0) return Option.none();

  return once(Option.some(new Date(Date.parse(now) + minutes * 60_000).toISOString()));
};

/** "today at 17:00", "tomorrow 9:00", "tomorrow at 9am". */
const dayForm = (text: string, zone: ScheduleTimeZone, now: Timestamp) => {
  const match = new RegExp(`^(today|tomorrow)${AT}${TIME}$`).exec(text);
  const time = match === null ? null : clockTime(match[2]!);

  if (match === null || time === null) return Option.none();
  const ahead = match[1] === "tomorrow" ? 86_400_000 : 0;
  const day = partsIn(zone, new Date(Date.parse(now) + ahead).toISOString());

  return once(wallClock(zone, { year: day.year, month: day.month, day: day.day, ...time }));
};

/** Which days a repeat names: "every day", "daily", "weekdays", "every sunday", "mondays". */
const days = (text: string): string | null => {
  if (/^(?:every\s+day|daily|each\s+day)$/.test(text)) return "*";

  if (/^(?:every\s+|on\s+)?weekdays?$/.test(text)) return "1-5";

  if (/^(?:every\s+|on\s+)?weekends?$/.test(text)) return "0,6";
  // "on monday" is one Monday, left to the model; "mondays" and "every monday" repeat.
  const named = /^(?:every\s+|each\s+)?([a-z]+?)s?$/.exec(text);
  const plain = /^(?:every|each)\s/.test(text) || text.endsWith("s");
  const day = named === null ? undefined : DAY_NAMES.get(named[1]!);

  return day === undefined || !plain ? null : String(day);
};

/** "every weekday at 8", "sundays at noon", "daily at 9:30". */
const repeatAt = (text: string) => {
  const match = new RegExp(`^(.+?)${AT}${TIME}$`).exec(text);
  const which = match === null ? null : days(match[1]!);
  const time = match === null ? null : clockTime(match[2]!);

  if (which === null || time === null) return Option.none();

  return Option.some(cron(`${time.minute} ${time.hour} * * ${which}`));
};

/** "every 15 minutes", "every hour", "hourly", "every 2 hours"; steps that divide evenly only. */
const every = (text: string) => {
  if (/^(?:every\s+minute)$/.test(text)) return Option.some(cron("* * * * *"));

  if (/^(?:every\s+hour|hourly)$/.test(text)) return Option.some(cron("0 * * * *"));
  const minutes = /^every\s+(\d+)\s+min(?:ute)?s?$/.exec(text);

  if (minutes !== null) {
    const n = Number(minutes[1]);

    return n >= 1 && n < 60 && 60 % n === 0
      ? Option.some(cron(n === 1 ? "* * * * *" : `*/${n} * * * *`))
      : Option.none();
  }

  const hours = /^every\s+(\d+)\s+(?:hr|hour)s?$/.exec(text);
  const n = hours === null ? 0 : Number(hours[1]);

  return n >= 2 && n < 24 && 24 % n === 0 ? Option.some(cron(`0 */${n} * * *`)) : Option.none();
};

/** "weekly", "every week": this weekday, at this minute, from next week on. */
const weekly = (text: string, zone: ScheduleTimeZone, now: Timestamp) => {
  if (!/^(?:weekly|every\s+week)$/.test(text)) return Option.none();
  const at = partsIn(zone, now);

  return Option.some(cron(`${at.minute} ${at.hour} * * ${at.weekDay}`));
};

/** Lower case, single spaces, no closing full stop. */
export const normalize = (words: string) =>
  words
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "");

/** The rule `words` name in `zone` as of `now`, or none when they need the model. */
export const readWords = (
  words: string,
  zone: ScheduleTimeZone,
  now: Timestamp
): Option.Option<ScheduleRule> => {
  const text = normalize(words);

  return inForm(text, now).pipe(
    Option.orElse(() => dayForm(text, zone, now)),
    Option.orElse(() => every(text)),
    Option.orElse(() => weekly(text, zone, now)),
    Option.orElse(() => repeatAt(text))
  );
};
