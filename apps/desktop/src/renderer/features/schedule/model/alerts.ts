/**
 * What a Schedule's trouble says (ADR 0145): the toast and native banner for an alert as it
 * happens, and the Scheduled list's lane, which says the same from the Schedule alone afterwards.
 */
import { SCHEDULE_FAILURE_LIMIT } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { ScheduleAlert, ScheduleData } from "../../../store/hostSchedules.ts";
import { dayWord, ruleWords, whenWords } from "./rule.ts";

export interface AlertCopy {
  readonly title: string;
  /** The rule and the Workspace: "Weekdays 9:00 · webapp". */
  readonly subtitle: string;
  readonly body: string;
}

const REFUSED: Readonly<Record<"revoked" | "limit", string>> = {
  revoked: "The agent that made it no longer has the authority it was made with.",
  limit: "Too many agent sessions it started are still running.",
};

const PAUSED: Readonly<Record<"failures" | "target" | "invalid", string>> = {
  failures: `It couldn't start ${SCHEDULE_FAILURE_LIMIT} times in a row. Resume it once that's fixed.`,
  target: "Its session was archived or deleted, so there's nowhere to send it.",
  invalid: "Its time or grace period can't be worked out. Change its time, or cancel it.",
};

/** "Dec 13 at 9:00", or "today at 9:00". */
const due = (scheduledFor: string, zone: string, now: Date) =>
  whenWords(new Date(scheduledFor), zone, now);

const message = (schedule: ScheduleData) => `“${schedule.message}”`;

/** The banner and toast for one alert, read against its Schedule as it stands. */
export const alertCopy = (
  alert: ScheduleAlert,
  schedule: ScheduleData,
  workspace: string,
  now: Date
): AlertCopy => {
  const subtitle = `${ruleWords(schedule.rule, schedule.zone, now).label} · ${workspace}`;

  return Match.value(alert).pipe(
    Match.withReturnType<AlertCopy>(),
    Match.when({ kind: "paused" }, (a) => ({
      title: "Schedule paused",
      subtitle,
      body: `${PAUSED[a.reason]} ${message(schedule)}`,
    })),
    Match.when({ kind: "skipped" }, (a) => ({
      title: "Schedule skipped",
      subtitle,
      body: `It was due ${due(a.scheduledFor, schedule.zone, now)} while the host was off or asleep, past its grace period. ${message(schedule)}`,
    })),
    Match.when({ kind: "refused" }, (a) => ({
      title: "Schedule refused",
      subtitle,
      body: `${REFUSED[a.reason]} ${message(schedule)}`,
    })),
    Match.exhaustive
  );
};

/** "Dec 13" or "today" for when a missed or refused firing was due. */
const dueDay = (scheduledFor: string, zone: string, now: Date) =>
  dayWord(new Date(scheduledFor), zone, now);

/** Why the last firing didn't happen, when that is still the news: "skipped Dec 13 · host was off". */
const lastTrouble = (schedule: ScheduleData, now: Date): string | null => {
  const last = schedule.lastFiring;

  if (last === null) return null;
  const outcome = last.outcome;
  const day = dueDay(last.scheduledFor, schedule.zone, now);

  if (Predicate.isTagged(outcome, "Skipped") && outcome.reason === "missed")
    return `skipped ${day} · host was off`;

  if (Predicate.isTagged(outcome, "Failed") && outcome.reason === "revoked")
    return `refused ${day} · its grant was revoked`;

  if (Predicate.isTagged(outcome, "Failed") && outcome.reason === "limit")
    return `refused ${day} · too many running`;

  if (Predicate.isTagged(outcome, "Failed") && outcome.reason === "interrupted")
    return "interrupted · the host restarted while sending it";

  return null;
};

const PAUSE_LANE: Readonly<Record<NonNullable<ScheduleData["pauseReason"]>, string>> = {
  requested: "paused",
  user: "paused by you",
  failures: `paused · ${SCHEDULE_FAILURE_LIMIT} firings failed`,
  target: "paused · its session was archived",
  invalid: "paused · its time can't be worked out",
};

/**
 * The list's lane: "next tomorrow at 9:00", "paused · 3 firings failed", "skipped Dec 13 · host
 * was off", "done". Readable on return without any toast.
 */
export const whenLane = (schedule: ScheduleData, now: Date) => {
  if (schedule.state === "paused") return PAUSE_LANE[schedule.pauseReason ?? "requested"];

  const trouble = lastTrouble(schedule, now);

  if (trouble !== null) return trouble;

  if (schedule.state === "done" || schedule.nextFiringAt === null) return "done";

  return `next ${whenWords(new Date(schedule.nextFiringAt), schedule.zone, now)}`;
};
