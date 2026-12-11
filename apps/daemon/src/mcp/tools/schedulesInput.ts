/// <reference lib="esnext.temporal" />
/** The `schedule` tool's input and the code that reads its times: agents never send plain words. */
import {
  CronExpression,
  SCHEDULE_MIN_INTERVAL_MINUTES,
  ScheduleRule,
  ScheduleShortId,
  ScheduleTimeInvalid,
  ScheduleTimeZone,
  ScheduleTooOften,
} from "@polaris/protocol";
import { Cron, Effect, Predicate, Schema } from "effect";
import { cronTooOften } from "../../schedules/timeReader/rule.ts";
import { localTime } from "./schedulesFormat.ts";

const Ref = (verb: string) =>
  ScheduleShortId.annotate({ description: `The short id of the Schedule to ${verb}, e.g. "s3".` });

const message = Schema.NonEmptyString.check(Schema.isMaxLength(20_000)).annotate({
  description: "What is sent when it fires, as a prompt to an agent. Up to 20,000 characters.",
});

const at = Schema.String.annotate({
  description:
    'Fire once: an ISO time ("2026-12-13T12:00", read in timezone unless it carries an offset or Z) or a relative "in 2h", "in 45m", "in 1d", "in 1h30m".',
});

const cron = Schema.String.annotate({
  description:
    'Repeat: a 5-field cron (minute hour day-of-month month weekday) read in timezone, at least 5 minutes apart. "0 12 * * 0" is Sundays at 12:00, "0 9 * * 1-5" weekdays at 9:00.',
});

const timezone = Schema.String.annotate({
  description: 'An IANA time zone such as "America/New_York". Default: the Host\'s.',
});

const target = Schema.Literals(["own", "new"]).annotate({
  description:
    '"own": a Turn in this session (default for at). "new": a new Agent Session in this Workspace with this session\'s Harness, Model and permission mode (default for cron).',
});

const fields = {
  at: Schema.optionalKey(at),
  cron: Schema.optionalKey(cron),
  timezone: Schema.optionalKey(timezone),
  target: Schema.optionalKey(target),
};

export const CreateInput = Schema.Struct({ message, ...fields });

export const ChangeInput = Schema.Struct({
  change: Ref("change"),
  message: Schema.optionalKey(message),
  ...fields,
});

export const PauseInput = Schema.Struct({ pause: Ref("pause") });

export const ResumeInput = Schema.Struct({ resume: Ref("resume") });

export const CancelInput = Schema.Struct({ cancel: Ref("cancel for good") });

export const RunInput = Schema.Struct({ run: Ref("fire now, whatever its state") });

export const scheduleAlternatives = [
  CreateInput,
  ChangeInput,
  PauseInput,
  ResumeInput,
  CancelInput,
  RunInput,
] as const;

export const ScheduleInput = Schema.Union(scheduleAlternatives);

export type ScheduleInput = typeof ScheduleInput.Type;

export interface TimeFields {
  readonly at?: string;
  readonly cron?: string;
}

export const ListInput = Schema.Struct({
  id: Schema.optionalKey(
    ScheduleShortId.annotate({ description: 'One Schedule in full, with its whole message: "s3".' })
  ),
  state: Schema.optionalKey(
    Schema.Literals(["active", "paused", "done"]).annotate({
      description: "Only Schedules in this state. Default: all, active first.",
    })
  ),
  after: Schema.optionalKey(
    ScheduleShortId.annotate({
      description: 'The next page: the short id the last page ended on, e.g. "s40".',
    })
  ),
});

const invalid = (field: ScheduleTimeInvalid["field"], why: string) =>
  Effect.fail(new ScheduleTimeInvalid({ field, message: why }));

const UNITS = new Map([
  ["d", 86_400],
  ["h", 3600],
  ["m", 60],
]);

const RELATIVE = /^in\s+((?:\d+\s*(?:d|days?|h|hrs?|hours?|m|mins?|minutes?)\s*)+)$/i;

const PART = /(\d+)\s*([dhm])/gi;

/** Seconds from now in "in 2h", "in 1h30m", "in 90 minutes"; null when it isn't relative. */
export const relativeSeconds = (words: string): number | null => {
  const matched = RELATIVE.exec(words.trim());

  if (matched === null) return null;

  return [...(matched[1] ?? "").matchAll(PART)].reduce(
    (sum, [, count, unit]) => sum + Number(count) * (UNITS.get((unit ?? "").toLowerCase()) ?? 0),
    0
  );
};

const LOCAL = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

const OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

/** Why an ISO time names no instant in `zone`: an impossible date, or a local time it skips or repeats. */
type NotAnInstant = "form" | "date" | "local";

/** An ISO time: with an offset or Z as given, without one read on the wall clock of `zone`. */
const isoInstant = (text: string, zone: ScheduleTimeZone): Date | NotAnInstant => {
  const normalized = text.replace(" ", "T");
  const offset = OFFSET.test(text);

  if (!offset && !LOCAL.test(text)) return "form";
  let local: Temporal.PlainDateTime;

  try {
    // Parsing alone rejects February 30; an offset form's date is checked the same way.
    local = Temporal.PlainDateTime.from(normalized.replace(/(Z|[+-]\d{2}:?\d{2})$/i, ""), {
      overflow: "reject",
    });
  } catch {
    return "date";
  }

  if (offset) return new Date(Temporal.Instant.from(normalized).epochMilliseconds);

  try {
    const zoned = local.toZonedDateTime(zone, { disambiguation: "reject" });

    return new Date(zoned.epochMilliseconds);
  } catch {
    return "local";
  }
};

const AT_FORMS = 'an ISO time such as "2026-12-13T12:00" or a relative "in 2h"';

const notAnInstant = (text: string, zone: ScheduleTimeZone, why: NotAnInstant) => {
  const quoted = `"${clip(text)}"`;

  const reasons: Record<NotAnInstant, string> = {
    form: `${quoted} isn't ${AT_FORMS}.`,
    date: `${quoted} names a date that doesn't exist.`,
    local: `${quoted} doesn't happen exactly once in ${zone}: the clocks skip or repeat it at an offset change.`,
  };

  return invalid("at", reasons[why]);
};

/** A one-off rule from `at`, which must be in the future. */
export const onceRule = (text: string, zone: ScheduleTimeZone, now: Date) =>
  Effect.gen(function* () {
    const seconds = relativeSeconds(text);

    const instant =
      seconds === null ? isoInstant(text.trim(), zone) : new Date(now.getTime() + seconds * 1000);

    if (!(instant instanceof Date)) return yield* notAnInstant(text, zone, instant);

    if (seconds === 0 || instant.getTime() <= now.getTime())
      return yield* invalid(
        "at",
        `${localTime(instant.toISOString(), zone, now)} ${zone} is not in the future (it is ${localTime(now.toISOString(), zone, now)} there now).`
      );

    return ScheduleRule.cases.Once.make({ at: instant.toISOString() });
  });

const isCron = Schema.is(CronExpression);

/** A repeating rule from `cron`: five fields Effect's Cron reads, at least the floor apart in `zone`. */
export const cronRule = (text: string, zone: ScheduleTimeZone, now: Date) => {
  const expression = text.trim();

  if (!isCron(expression))
    return invalid(
      "cron",
      `"${clip(text)}" isn't a 5-field cron (minute hour day-of-month month weekday).`
    );

  // The reader's check: elapsed time in the zone, so an offset change can't bring two firings close.
  return cronTooOften(Cron.parseUnsafe(expression, zone), zone, now)
    ? Effect.fail(new ScheduleTooOften({ minimumMinutes: SCHEDULE_MIN_INTERVAL_MINUTES }))
    : Effect.succeed(ScheduleRule.cases.Cron.make({ expression }));
};

const isZone = Schema.is(ScheduleTimeZone);

export const zoneOf = (text: string | undefined, fallback: ScheduleTimeZone) =>
  text === undefined
    ? Effect.succeed(fallback)
    : isZone(text)
      ? Effect.succeed(text)
      : invalid("timezone", `"${clip(text)}" isn't an IANA time zone.`);

/** The rule `at` or `cron` names; undefined when neither is given. Both is a refusal. */
export const ruleOf = (input: TimeFields, zone: ScheduleTimeZone, now: Date) => {
  if (input.at !== undefined && input.cron !== undefined)
    return invalid("at", "Pass at (once) or cron (repeating), not both.");

  if (input.at !== undefined) return onceRule(input.at, zone, now);

  return input.cron === undefined ? Effect.succeed(undefined) : cronRule(input.cron, zone, now);
};

/** Input is quoted back clipped, so a long mistake doesn't fill the transcript. */
const clip = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

export const isOnce = (rule: ScheduleRule) => Predicate.isTagged(rule, "Once");
