/** What the `schedules` and `schedule` tools say: times on the Schedule's own wall clock. */
import type {
  Schedule,
  ScheduleFiring,
  ScheduleRule,
  ScheduleTimeZone,
  SessionId,
  Timestamp,
  WorkspaceId,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import { TEXT_CAP } from "./shared.ts";

/** Who is reading: its own session reads as "this session"; Workspaces by name. */
export interface Reader {
  readonly sessionId: SessionId;
  readonly workspaceNames: ReadonlyMap<WorkspaceId, string>;
  readonly now: Date;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "Dec 13 12:00" on `zone`'s wall clock; the year only when it isn't this one. */
export const localTime = (at: Timestamp, zone: ScheduleTimeZone, now: Date) => {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  const parts = (date: Date) =>
    Object.fromEntries(format.formatToParts(date).map((part) => [part.type, part.value]));

  const when = parts(new Date(at));
  const year = when.year === parts(now).year ? "" : ` ${when.year}`;

  return `${when.month} ${when.day}${year} ${when.hour}:${when.minute}`;
};

const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

const NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const dayIndex = (field: string) => {
  const named = NAMES.indexOf(field.toLowerCase());

  return named >= 0 ? named : /^[0-7]$/.test(field) ? Number(field) % 7 : null;
};

const listed = (words: ReadonlyArray<string>) =>
  words.length <= 1
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;

const weekdays = (field: string) => {
  if (field === "*") return "Every day";

  if (field === "1-5" || field.toLowerCase() === "mon-fri") return "Weekdays";

  if (field === "0,6" || field === "6,0") return "Weekends";
  const days = field.split(",").map(dayIndex);

  return days.every((day) => day !== null) ? listed(days.map((day) => DAYS[day ?? 0] ?? "")) : null;
};

const ordinal = (n: number) => {
  const suffix =
    n % 10 === 1 && n !== 11
      ? "st"
      : n % 10 === 2 && n !== 12
        ? "nd"
        : n % 10 === 3 && n !== 13
          ? "rd"
          : "th";

  return `${n}${suffix}`;
};

const NUMBER = /^\d+$/;

/** A cron in words for the common shapes; anything else is quoted as given. */
export const cronWords = (expression: string) => {
  const [minute = "", hour = "", dom = "", month = "", dow = ""] = expression.split(" ");
  const quoted = `On cron "${expression}"`;
  const every = /^\*\/(\d+)$/.exec(minute);

  if (month !== "*" || (dom !== "*" && dow !== "*")) return quoted;

  if (every !== null && hour === "*" && dom === "*" && dow === "*")
    return `Every ${every[1]} minutes`;

  if (!NUMBER.test(minute)) return quoted;

  if (hour === "*" && dom === "*" && dow === "*") return `Every hour at :${pad(Number(minute))}`;

  if (!NUMBER.test(hour)) return quoted;
  const time = `${pad(Number(hour))}:${pad(Number(minute))}`;

  if (dom !== "*")
    return NUMBER.test(dom) ? `The ${ordinal(Number(dom))} of each month at ${time}` : quoted;
  const days = weekdays(dow);

  return days === null ? quoted : `${days} at ${time}`;
};

/** "Sundays at 12:00 America/New_York", or "once, Dec 13 12:00 America/New_York". */
export const ruleWords = (rule: ScheduleRule, zone: ScheduleTimeZone, now: Date) =>
  Match.valueTags(rule, {
    Once: ({ at }) => `once, ${localTime(at, zone, now)} ${zone}`,
    Cron: ({ expression }) => `${cronWords(expression)} ${zone}`,
  });

export const targetWords = (schedule: Schedule, reader: Reader) =>
  Match.valueTags(schedule.target, {
    NewSession: () =>
      `a new session in ${reader.workspaceNames.get(schedule.workspaceId) ?? schedule.workspaceId}`,
    OwnSession: ({ sessionId }) =>
      sessionId === reader.sessionId ? "a Turn in this session" : `a Turn in session ${sessionId}`,
  });

const firingWords = (firing: ScheduleFiring, reader: Reader) =>
  Match.valueTags(firing.outcome, {
    Fired: ({ sessionId, turnId }) =>
      sessionId === reader.sessionId
        ? turnId === null
          ? "queued as this session's next Turn"
          : "sent to this session"
        : `started session ${sessionId}`,
    Skipped: ({ reason }) =>
      reason === "missed"
        ? "skipped: the Host was away past the grace period"
        : "skipped: the last firing's session was still working",
    Failed: ({ detail }) => `failed: ${detail}`,
  });

const PAUSED = {
  requested: "paused",
  failures: "paused after 3 firings in a row failed",
  target: "paused: its session was archived or deleted",
} as const;

const stateWords = (schedule: Schedule, now: Date) =>
  Match.value(schedule.state).pipe(
    Match.when("active", () =>
      schedule.nextFiringAt === null
        ? "nothing further due"
        : `next ${localTime(schedule.nextFiringAt, schedule.zone, now)}`
    ),
    Match.when("paused", () => PAUSED[schedule.pauseReason ?? "requested"]),
    Match.when("done", () => "done"),
    Match.exhaustive
  );

/** "Dec 6 12:00 started session …"; empty before the first firing. */
const lastWords = (schedule: Schedule, reader: Reader) =>
  schedule.lastFiring === null
    ? []
    : [
        `${localTime(schedule.lastFiring.at, schedule.zone, reader.now)} ${firingWords(schedule.lastFiring, reader)}`,
      ];

const excerpt = (message: string, chars: number) => {
  const flat = message.replaceAll(/\s+/g, " ").trim();

  return flat.length > chars ? `${flat.slice(0, chars - 1)}…` : flat;
};

export const scheduleLine = (schedule: Schedule, reader: Reader) =>
  [
    schedule.shortId,
    ruleWords(schedule.rule, schedule.zone, reader.now),
    targetWords(schedule, reader),
    stateWords(schedule, reader.now),
    ...lastWords(schedule, reader).map((words) => `last ${words}`),
    `"${excerpt(schedule.message, 120)}"`,
  ].join(" · ");

const HOW =
  'Act on one with schedule {pause | resume | cancel | run: "<id>"} or {change: "<id>", …}.';

/** Active first by next firing, then paused, then done; cut whole lines to fit the cap. */
export const listing = (schedules: ReadonlyArray<Schedule>, reader: Reader) => {
  if (schedules.length === 0)
    return 'You have no Schedules. Make one with schedule {message, at: "in 2h"} or {message, cron: "0 9 * * 1-5"}.';
  const rank = { active: 0, paused: 1, done: 2 } as const;

  const sorted = schedules.toSorted(
    (a, b) =>
      rank[a.state] - rank[b.state] || (a.nextFiringAt ?? "￿").localeCompare(b.nextFiringAt ?? "￿")
  );

  const head = `${schedules.length} Schedule${schedules.length === 1 ? "" : "s"}:`;
  const lines = [head];
  let used = head.length + HOW.length + 200;

  for (const schedule of sorted) {
    const line = scheduleLine(schedule, reader);

    if (used + line.length + 1 > TEXT_CAP) break;
    lines.push(line);
    used += line.length + 1;
  }

  const cut = sorted.length - (lines.length - 1);

  return [
    ...lines,
    ...(cut > 0
      ? [`${cut} more not shown (paused and done last); cancel the ones you no longer need.`]
      : []),
    HOW,
  ].join("\n");
};

/** One Schedule in full: every field an agent acts on, and its whole message (capped). */
export const detail = (schedule: Schedule, reader: Reader) => {
  const head = [
    `${schedule.shortId}: ${ruleWords(schedule.rule, schedule.zone, reader.now)}, ${targetWords(schedule, reader)}.`,
    `State: ${stateWords(schedule, reader.now)}.`,
    ...(schedule.endsAt === null
      ? []
      : [`Ends: ${localTime(schedule.endsAt, schedule.zone, reader.now)}.`]),
    ...lastWords(schedule, reader).map((words) => `Last firing: ${words}.`),
    "Message:",
  ].join("\n");

  const room = TEXT_CAP - head.length - 120;

  const body =
    schedule.message.length > room
      ? `${schedule.message.slice(0, room)}\n[Message cut at ${room} of ${schedule.message.length} characters.]`
      : schedule.message;

  return `${head}\n${body}`;
};

const cancelHint = (schedule: Schedule) => `Cancel with schedule {cancel: "${schedule.shortId}"}.`;

const nextHint = (schedule: Schedule, now: Date) =>
  Predicate.isTagged(schedule.rule, "Cron") && schedule.nextFiringAt !== null
    ? [`Next: ${localTime(schedule.nextFiringAt, schedule.zone, now)}.`]
    : [];

/** "Scheduled s3: Sundays at 12:00 America/New_York, a new session in webapp. Next: …" */
export const saved = (
  verb: "Scheduled" | "Changed" | "Resumed",
  schedule: Schedule,
  reader: Reader
) =>
  [
    `${verb} ${schedule.shortId}: ${ruleWords(schedule.rule, schedule.zone, reader.now)}, ${targetWords(schedule, reader)}.`,
    ...nextHint(schedule, reader.now),
    cancelHint(schedule),
  ].join(" ");

export const paused = (schedule: Schedule) =>
  `Paused ${schedule.shortId}: it won't fire until you resume it with schedule {resume: "${schedule.shortId}"}.`;

export const cancelled = (id: string) => `Cancelled ${id}. It won't fire again.`;

export const ran = (schedule: Schedule, reader: Reader) =>
  [
    `Ran ${schedule.shortId} now: ${schedule.lastFiring === null ? "nothing was recorded" : firingWords(schedule.lastFiring, reader)}.`,
    ...nextHint(schedule, reader.now),
  ].join(" ");
