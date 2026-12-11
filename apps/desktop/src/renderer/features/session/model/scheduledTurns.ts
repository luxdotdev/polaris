/**
 * Turns an agent scheduled into its own session (ADR 0145; DESIGN.md, New schedule: Scheduled
 * Turns): the session's Schedules with something still due, soonest first, for its notice strip.
 */
import { Predicate } from "effect";
import type { ScheduleData } from "../../../store/hostSchedules.ts";
import { ruleWords, whenWords } from "../../schedule/model/rule.ts";

export interface ScheduledTurn {
  readonly id: ScheduleData["id"];
  /** "Today 15:00", "Weekdays 9:00". */
  readonly label: string;
  readonly message: string;
  /** A repeating rule: cancelling it asks first, as a Once doesn't. */
  readonly repeats: boolean;
  readonly nextFiringAt: string;
  readonly zone: string;
}

/** Schedules that send a Turn into `sessionId` and have a next firing; paused and done ones don't. */
export const scheduledTurns = (
  schedules: ReadonlyArray<ScheduleData>,
  sessionId: string,
  now: Date
): ReadonlyArray<ScheduledTurn> =>
  schedules
    .flatMap((s) =>
      Predicate.isTagged(s.target, "OwnSession") &&
      s.target.sessionId === sessionId &&
      s.state === "active" &&
      s.nextFiringAt !== null
        ? [
            {
              id: s.id,
              label: ruleWords(s.rule, s.zone, now).label,
              message: s.message,
              repeats: Predicate.isTagged(s.rule, "Cron"),
              nextFiringAt: s.nextFiringAt,
              zone: s.zone,
            },
          ]
        : []
    )
    .sort((a, b) => a.nextFiringAt.localeCompare(b.nextFiringAt));

/** The strip's input: the session's scheduled Turns and "next today at 15:00" from the soonest. */
export const scheduledNotice = (
  schedules: ReadonlyArray<ScheduleData>,
  sessionId: string,
  now: Date
) => {
  const entries = scheduledTurns(schedules, sessionId, now);
  const [first] = entries;

  return {
    entries,
    next:
      first === undefined ? "" : `next ${whenWords(new Date(first.nextFiringAt), first.zone, now)}`,
  };
};
