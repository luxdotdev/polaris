/// <reference lib="esnext.temporal" />
/**
 * What is due when the timer wakes or the Daemon starts (ADR 0145): a missed time fires once
 * inside its grace period, several misses collapsing into it, and is skipped past it.
 */
import { lastAutomaticAtOf, SCHEDULE_MIN_INTERVAL_MINUTES, type Schedule } from "@polaris/protocol";
import { Predicate } from "effect";
import { millisOf, missedOccurrences, nextFiring } from "./time.ts";

export interface DueOccurrence {
  /** The occurrence acted on: the latest that has come. */
  readonly scheduledFor: number;
  /** Earlier occurrences collapsed into it. */
  readonly missed: number;
  /** Still inside the grace period, so it fires; otherwise it is skipped as missed. */
  readonly inGrace: boolean;
  /** The firing after it; null when nothing further is due. */
  readonly next: number | null;
}

/** The next firing of an active Schedule from `now`: a one-off's instant, or the rule's next match. */
export const nextFrom = (schedule: Pick<Schedule, "rule" | "zone" | "endsAt">, now: number) =>
  nextFiring(schedule.rule, schedule.zone, now, schedule.endsAt);

const FLOOR = Temporal.Duration.from({ minutes: SCHEDULE_MIN_INTERVAL_MINUTES });

const instant = (millis: number) => Temporal.Instant.fromEpochMilliseconds(millis);

/** The earliest instant, in elapsed time, a firing after the one at `millis` may come. */
const pastFloor = (millis: number) => instant(millis).add(FLOOR).epochMilliseconds;

/** Still inside the grace period at `now`, measured in elapsed time; null grace is unlimited. */
const inGrace = (latest: number, now: number, graceSeconds: number | null) =>
  graceSeconds === null ||
  Temporal.Instant.compare(instant(now), instant(latest).add({ seconds: graceSeconds })) <= 0;

type Timed = Pick<
  Schedule,
  "rule" | "zone" | "endsAt" | "lastFiring" | "lastAutomaticAt" | "pending"
>;

/** No automatic firing of a repeating rule comes within 5 elapsed minutes of the last one. */
const floorOf = (schedule: Timed, rule: Schedule["rule"]) => {
  if (Predicate.isTagged(rule, "Once")) return Number.NEGATIVE_INFINITY;
  const at = lastAutomaticAtOf(schedule);
  let last = at === undefined ? Number.NEGATIVE_INFINITY : millisOf(at);

  for (const handoff of schedule.pending)
    if (!handoff.manual) last = Math.max(last, millisOf(handoff.scheduledFor));

  return Number.isFinite(last) ? pastFloor(last) : last;
};

/** The next firing from `now`, kept past the floor after the last automatic firing. */
export const nextAfter = (
  schedule: Timed,
  now: number,
  fields: Pick<Timed, "rule" | "zone" | "endsAt"> = schedule
) => nextFrom(fields, Math.max(now, floorOf(schedule, fields.rule) - 1));

/** An active Schedule's next firing as it stands, the floor applied: null when none is coming. */
export const firstDue = (schedule: Schedule): number | null => {
  if (schedule.state !== "active" || schedule.nextFiringAt === null) return null;
  const first = millisOf(schedule.nextFiringAt);

  return first >= floorOf(schedule, schedule.rule) ? first : nextAfter(schedule, first);
};

/** The occurrence due at `now`, or null when the Schedule is not active or not yet due. */
export const dueOccurrence = (schedule: Schedule, now: number): DueOccurrence | null => {
  const first = firstDue(schedule);

  if (first === null || first > now) return null;

  const { latest, earlier } = missedOccurrences(
    schedule.rule,
    schedule.zone,
    first,
    now,
    schedule.endsAt
  );

  return {
    scheduledFor: latest,
    missed: earlier,
    inGrace: inGrace(latest, now, schedule.graceSeconds),
    next: Predicate.isTagged(schedule.rule, "Once")
      ? null
      : nextFrom(schedule, Math.max(now, pastFloor(latest) - 1)),
  };
};

/** Its first due time; one that can't be evaluated is due at once, so the pass pauses it. */
const dueAt = (schedule: Schedule): number | null => {
  try {
    return firstDue(schedule);
  } catch {
    return Number.NEGATIVE_INFINITY;
  }
};

/** The earliest next firing among active Schedules, leaving out `busy` ones; null when none. */
export const earliestDue = (
  schedules: Iterable<Schedule>,
  busy: ReadonlySet<string>
): number | null => {
  let earliest: number | null = null;

  for (const schedule of schedules) {
    const at = busy.has(schedule.id) ? null : dueAt(schedule);

    if (at === null) continue;
    earliest = earliest === null ? at : Math.min(earliest, at);
  }

  return earliest;
};
