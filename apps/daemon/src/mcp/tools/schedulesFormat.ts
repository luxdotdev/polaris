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

/** Metadata quoted back (a Workspace name, a failure's detail) is cut to this, so it can't crowd out the rest. */
const FIELD_MAX = 160;

/** `text` on one line, cut to `chars` with an ellipsis. */
export const excerpt = (text: string, chars: number = FIELD_MAX) => {
  const flat = text.replaceAll(/\s+/g, " ").trim();

  return flat.length > chars ? `${flat.slice(0, chars - 1)}…` : flat;
};

const CUT = " […]";

/** `text` then `tail`, within the cap: the middle of `text` is cut so the tail's next action stays. */
export const capped = (text: string, tail = "") =>
  text.length + tail.length <= TEXT_CAP
    ? `${text}${tail}`
    : `${text.slice(0, Math.max(0, TEXT_CAP - tail.length - CUT.length))}${CUT}${tail}`;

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
  const quoted = `On cron "${excerpt(expression)}"`;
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
      `a new session in ${excerpt(reader.workspaceNames.get(schedule.workspaceId) ?? schedule.workspaceId)}`,
    OwnSession: ({ sessionId }) =>
      sessionId === reader.sessionId
        ? "a Turn in this session"
        : `a Turn in session ${excerpt(sessionId)}`,
  });

const INTERRUPTED = "interrupted · the host restarted while sending it";

const firingWords = (firing: ScheduleFiring, reader: Reader) =>
  Match.valueTags(firing.outcome, {
    Fired: ({ sessionId, turnId }) =>
      sessionId === reader.sessionId
        ? turnId === null
          ? "queued as this session's next Turn"
          : "sent to this session"
        : `started session ${excerpt(sessionId)}`,
    Skipped: ({ reason }) =>
      reason === "missed"
        ? "skipped: the Host was away past the grace period"
        : "skipped: the last firing's session was still working",
    Failed: ({ reason, detail }) =>
      reason === "interrupted" ? INTERRUPTED : `failed: ${excerpt(detail)}`,
  });

const PAUSED = {
  requested: "paused",
  user: "paused by the user; only the user can resume or run it",
  failures: "paused after 3 firings in a row failed",
  target: "paused: its session was archived or deleted",
  invalid: "paused: its time or grace period can't be worked out; change its time or cancel it",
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

export interface ListPage {
  readonly state?: Schedule["state"] | undefined;
  /** The short id the previous page ended on. */
  readonly after?: string | undefined;
}

const RANK = { active: 0, paused: 1, done: 2 } as const;

const ordered = (schedules: ReadonlyArray<Schedule>) =>
  schedules.toSorted(
    (a, b) =>
      RANK[a.state] - RANK[b.state] ||
      (a.nextFiringAt ?? "￿").localeCompare(b.nextFiringAt ?? "￿") ||
      a.shortId.localeCompare(b.shortId, undefined, { numeric: true })
  );

const nextPage = (cut: number, last: string, state: ListPage["state"]) =>
  `${cut} more not shown. Next page: schedules {${state === undefined ? "" : `state: "${state}", `}after: "${last}"}${state === undefined ? '; or pass state: "active", "paused" or "done"' : ""}.`;

/**
 * Active first by next firing, then paused, then done, from the one after `after`; whole lines
 * cut to fit the cap. Null when `after` isn't in the list.
 */
export const listing = (
  schedules: ReadonlyArray<Schedule>,
  reader: Reader,
  page: ListPage = {}
): string | null => {
  const sorted = ordered(
    page.state === undefined ? schedules : schedules.filter((s) => s.state === page.state)
  );

  const from = page.after === undefined ? 0 : sorted.findIndex((s) => s.shortId === page.after) + 1;

  if (from === 0 && page.after !== undefined) return null;

  if (sorted.length === 0)
    return page.state === undefined
      ? 'You have no Schedules. Make one with schedule {message, at: "in 2h"} or {message, cron: "0 9 * * 1-5"}.'
      : `You have no ${page.state} Schedules. Call schedules without state for all of them.`;
  const rest = sorted.slice(from);
  const kind = page.state === undefined ? "" : ` ${page.state}`;

  const head =
    from === 0
      ? `${sorted.length}${kind} Schedule${sorted.length === 1 ? "" : "s"}:`
      : `${sorted.length}${kind} Schedules; ${rest.length} after ${page.after}:`;

  const lines = [head];
  let used = head.length + HOW.length + 300;

  for (const schedule of rest) {
    const line = scheduleLine(schedule, reader);

    if (used + line.length + 1 > TEXT_CAP) break;
    lines.push(line);
    used += line.length + 1;
  }

  const shown = lines.length - 1;
  const cut = rest.length - shown;
  const last = rest[shown - 1]?.shortId ?? page.after ?? "";

  return capped([...lines, ...(cut > 0 ? [nextPage(cut, last, page.state)] : []), HOW].join("\n"));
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

  const room = Math.max(0, TEXT_CAP - head.length - 120);

  const body =
    schedule.message.length > room
      ? `${schedule.message.slice(0, room)}\n[Message cut at ${room} of ${schedule.message.length} characters.]`
      : schedule.message;

  return capped(`${head}\n${body}`);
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
  capped(
    [
      `${verb} ${schedule.shortId}: ${ruleWords(schedule.rule, schedule.zone, reader.now)}, ${targetWords(schedule, reader)}.`,
      ...nextHint(schedule, reader.now),
    ].join(" "),
    ` ${cancelHint(schedule)}`
  );

export const paused = (schedule: Schedule) =>
  `Paused ${schedule.shortId}: it won't fire until you resume it with schedule {resume: "${schedule.shortId}"}.`;

export const cancelled = (id: string) => `Cancelled ${id}. It won't fire again.`;

/** A manual firing that went wrong: the reason in words, and the next call that gets past it. */
export interface RunRefusal {
  readonly code: string;
  readonly message: string;
  readonly fix: string;
}

const FAILURE_FIX = {
  start: (id: string) =>
    `Fix what stopped the session starting (sign the Harness in, restore the Workspace or worktree), then call schedule {run: "${id}"} again with a new requestId.`,
  revoked: () =>
    "Ask the user to allow this session to make Schedules again, or to run it from the Desktop App.",
  limit: (id: string) =>
    `Wait for a running session to finish, or ask the user to raise the limit, then call schedule {run: "${id}"} again with a new requestId.`,
  target: (id: string) =>
    `Its session was archived or deleted: call schedule {change: "${id}", target: "new"}, then run it.`,
  interrupted: (id: string) =>
    `Check the session before running again: the agent may have the message. If it doesn't, call schedule {run: "${id}"} again with a new requestId.`,
} as const;

/** What a manual run did, or why it failed; a skip is said plainly, and nothing was sent. */
export const ran = (schedule: Schedule, reader: Reader): string | RunRefusal => {
  const firing = schedule.lastFiring;
  const id = schedule.shortId;

  if (firing !== null && Predicate.isTagged(firing.outcome, "Failed"))
    return {
      code: "E-SCHEDULE-RUN",
      message: capped(
        firing.outcome.reason === "interrupted"
          ? `Ran ${id} now, but the host restarted while sending it, so whether the agent got it is unknown.`
          : `Ran ${id} now, but it failed: ${excerpt(firing.outcome.detail)}. Nothing was sent.`
      ),
      fix: FAILURE_FIX[firing.outcome.reason](id),
    };

  const what =
    firing === null
      ? "nothing was recorded"
      : Predicate.isTagged(firing.outcome, "Skipped")
        ? `${firingWords(firing, reader)}, so nothing was sent`
        : firingWords(firing, reader);

  return capped([`Ran ${id} now: ${what}.`, ...nextHint(schedule, reader.now)].join(" "));
};
