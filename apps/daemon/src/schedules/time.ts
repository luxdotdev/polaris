/**
 * A rule's times (ADR 0145): the next firing in the Schedule's IANA zone, the occurrences a
 * sleeping Host missed, and the checks behind `E-SCHEDULE-TIME` and `E-SCHEDULE-TOO-OFTEN`.
 * Times are epoch milliseconds; Effect's `Cron` reads the fields in the zone, so DST holds.
 */
import {
  SCHEDULE_GRACE_MAX_SECONDS,
  SCHEDULE_RECURRING_GRACE_SECONDS,
  SCHEDULE_MIN_INTERVAL_MINUTES,
  type ScheduleRule,
  ScheduleTimeInvalid,
  type ScheduleTimeZone,
  ScheduleTooOften,
  type Timestamp,
} from "@polaris/protocol";
import { Cron, Match, Predicate } from "effect";

/** Missed occurrences counted one by one at most; a longer sleep reports this many. */
export const MISSED_COUNT_CAP = 10_000;

/** Consecutive occurrences compared for the 5-minute floor. */
const FLOOR_SAMPLES = 512;

const MINUTE = 60_000;

export const iso = (millis: number): Timestamp => new Date(millis).toISOString();

export const millisOf = (timestamp: Timestamp): number => Date.parse(timestamp);

const cronOf = (expression: string, zone: ScheduleTimeZone) => Cron.parseUnsafe(expression, zone);

/** `Cron.next`, or null when the rule names no later time (it throws then). */
const nextMatch = (cron: Cron.Cron, after: number): number | null => {
  try {
    return Cron.next(cron, new Date(after)).getTime();
  } catch {
    return null;
  }
};

const withinEnd = (at: number | null, endsAt: Timestamp | null) =>
  at === null || (endsAt !== null && at > millisOf(endsAt)) ? null : at;

/** The first time the rule names after `after`, up to `endsAt`; a one-off's own instant. */
export const nextFiring = (
  rule: ScheduleRule,
  zone: ScheduleTimeZone,
  after: number,
  endsAt: Timestamp | null
): number | null =>
  Match.valueTags(rule, {
    Once: ({ at }) => millisOf(at),
    Cron: ({ expression }) => withinEnd(nextMatch(cronOf(expression, zone), after), endsAt),
  });

/** The occurrences from `first` (itself one) to `now`: the latest, and how many came before it. */
export interface Missed {
  readonly latest: number;
  readonly earlier: number;
}

/**
 * What a Host that slept from `first` to `now` missed. A one-off has one occurrence; a cron's
 * latest is its last match at or before `now` (and its end), and `earlier` is capped.
 */
export const missedOccurrences = (
  rule: ScheduleRule,
  zone: ScheduleTimeZone,
  first: number,
  now: number,
  endsAt: Timestamp | null
): Missed => {
  if (Predicate.isTagged(rule, "Once")) return { latest: first, earlier: 0 };
  const cron = cronOf(rule.expression, zone);
  const until = endsAt === null ? now : Math.min(now, millisOf(endsAt));
  let latest = first;
  let earlier = 0;

  for (let at = nextMatch(cron, first); at !== null && at <= until; at = nextMatch(cron, at)) {
    latest = at;
    earlier++;

    if (earlier >= MISSED_COUNT_CAP) {
      latest = lastMatchBy(cron, until) ?? at;
      break;
    }
  }

  return { latest, earlier };
};

/** The last match at or before `until`: `Cron.prev` is strict, and matches fall on whole minutes. */
const lastMatchBy = (cron: Cron.Cron, until: number): number | null => {
  try {
    return Cron.prev(cron, new Date(until + 1000)).getTime();
  } catch {
    return null;
  }
};

/** The shortest gap between consecutive firings from `from`, in minutes; null if it fires once or never. */
/** Gaps on the wall clock, read in UTC so a DST change never decides it; firings keep the floor (`due.ts`). */
export const shortestGapMinutes = (expression: string, from: number): number | null => {
  const cron = cronOf(expression, "UTC");
  let previous = nextMatch(cron, from);
  let shortest: number | null = null;

  for (let i = 0; previous !== null && i < FLOOR_SAMPLES; i++) {
    const next = nextMatch(cron, previous);

    if (next === null) break;
    const gap = (next - previous) / MINUTE;
    shortest = shortest === null ? gap : Math.min(shortest, gap);
    previous = next;
  }

  return shortest;
};

export interface RuleInput {
  readonly rule: ScheduleRule;
  readonly zone: ScheduleTimeZone;
  readonly endsAt: Timestamp | null;
}

const invalid = (field: ScheduleTimeInvalid["field"], message: string) =>
  new ScheduleTimeInvalid({ field, message });

const unreadable = (timestamp: Timestamp) => Number.isNaN(millisOf(timestamp));

const onceRefusal = (at: Timestamp, now: number) => {
  if (unreadable(at)) return invalid("at", `"${at}" is not a time.`);

  return millisOf(at) <= now ? invalid("at", "That time has already passed.") : null;
};

const cronRefusal = (expression: string, { zone, endsAt }: RuleInput, now: number) => {
  const first = nextMatch(cronOf(expression, zone), now);

  if (first === null) return invalid("cron", "This rule never names a time.");

  if (endsAt !== null && first > millisOf(endsAt))
    return invalid("end", "The rule names no time before its end.");
  const gap = shortestGapMinutes(expression, now);

  return gap !== null && gap < SCHEDULE_MIN_INTERVAL_MINUTES
    ? new ScheduleTooOften({ minimumMinutes: SCHEDULE_MIN_INTERVAL_MINUTES })
    : null;
};

/** A paused Schedule whose rule names no time left: resuming it would leave it with no next firing. */
export const noTimeLeft = ({ rule, endsAt }: Pick<RuleInput, "rule" | "endsAt">) =>
  invalid(
    endsAt !== null ? "end" : Predicate.isTagged(rule, "Once") ? "at" : "cron",
    "It has no time left to fire. Change its time, then resume it."
  );

/** An edit to an active Schedule leaving it no time past the 5-minute floor after its last firing. */
export const noTimeAfterFloor = ({ rule, endsAt }: Pick<RuleInput, "rule" | "endsAt">) =>
  invalid(
    endsAt !== null ? "end" : Predicate.isTagged(rule, "Once") ? "at" : "cron",
    `It names no time left to fire at least ${SCHEDULE_MIN_INTERVAL_MINUTES} minutes after its last firing.`
  );

/** Where none is given: an hour for a repeating rule, unlimited for a one-off. */
export const defaultGrace = (rule: ScheduleRule) =>
  Predicate.isTagged(rule, "Once") ? null : SCHEDULE_RECURRING_GRACE_SECONDS;

/** A grace period past a year and a day, which the protocol refuses on the wire too. */
export const graceRefusal = (graceSeconds: number | null | undefined) =>
  graceSeconds != null && graceSeconds > SCHEDULE_GRACE_MAX_SECONDS
    ? invalid("grace", "A grace period can be at most a year and a day.")
    : null;

/** Why a rule can't be saved at `now`, or null: the time, the end, and the 5-minute floor. */
export const ruleRefusal = (
  input: RuleInput,
  now: number
): ScheduleTimeInvalid | ScheduleTooOften | null => {
  if (input.endsAt !== null && unreadable(input.endsAt))
    return invalid("end", `"${input.endsAt}" is not a time.`);

  if (input.endsAt !== null && millisOf(input.endsAt) <= now)
    return invalid("end", "The end has already passed.");

  return Match.valueTags(input.rule, {
    Once: ({ at }) => onceRefusal(at, now),
    Cron: ({ expression }) => cronRefusal(expression, input, now),
  });
};
