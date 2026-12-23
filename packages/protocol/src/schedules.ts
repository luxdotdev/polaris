/**
 * Schedules (ENG-1512, ADR 0145): a saved message a Host's Daemon sends at a set time, once
 * or on a repeating rule. The Daemon folds them from `Schedule*` events on the Host stream;
 * `schedules.*` reads and changes them. Capability `schedules`.
 */
import { Cron, DateTime, Effect, Match, Option, Predicate, Result, Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { SessionPlacement } from "./commands.ts";
import { PermissionMode } from "./domain.ts";
import { NotFound, Unsupported } from "./errors.ts";
import { Grant, NotGranted } from "./extensions.ts";
import { HarnessKind } from "./harnesses.ts";
import {
  CommandId,
  ScheduleId,
  ScheduleShortId,
  Sequence,
  SessionId,
  Timestamp,
  TurnId,
  WorkspaceId,
} from "./ids.ts";
import { ModelId, ReasoningEffort } from "./models.ts";
import { Starter } from "./sessionGrants.ts";
import { setting } from "./settings.ts";
import { AUTO_SUGGESTED_REPLY_FALLBACKS } from "./suggestedReply.ts";

export const SCHEDULES_CAPABILITY = "schedules";

/** A repeating rule may not fire more often than this (`ScheduleTooOften`). */
export const SCHEDULE_MIN_INTERVAL_MINUTES = 5;

/** A repeating rule's grace period when none is given; a one-off's is unlimited (null). */
export const SCHEDULE_RECURRING_GRACE_SECONDS = 3600;

/** This many firings in a row that fail to start or are refused pause the Schedule. */
export const SCHEDULE_FAILURE_LIMIT = 3;

export const DEFAULT_SCHEDULE_AGENT_LIMIT = 10;

const nonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** The longest grace period a create or change may set: a year and a day. */
export const SCHEDULE_GRACE_MAX_SECONDS = 366 * 24 * 60 * 60;

/** The longest message a create or change may set, as the `schedule` tool allows. */
export const SCHEDULE_MESSAGE_MAX = 20_000;

/** The longest new Schedule id, Worktree base ref or Worktree path a create or change may set. */
export const SCHEDULE_ID_MAX = 256;

export const SCHEDULE_PATH_MAX = 4096;

const GraceSeconds = nonNegativeInt.check(Schema.isLessThanOrEqualTo(SCHEDULE_GRACE_MAX_SECONDS));

const ScheduleMessage = Schema.NonEmptyString.check(Schema.isMaxLength(SCHEDULE_MESSAGE_MAX));

/** The longest cron kept; any real rule's lists fit well inside it. */
export const SCHEDULE_CRON_MAX = 200;

/** A failed firing's detail is cut to this before it is recorded. */
export const SCHEDULE_FAILURE_DETAIL_MAX = 500;

const FailureDetail = Schema.String.check(Schema.isMaxLength(SCHEDULE_FAILURE_DETAIL_MAX));

/** Five fields (minute hour day month weekday), single spaces between; no seconds field. */
export const CronExpression = Schema.String.check(
  Schema.isMaxLength(SCHEDULE_CRON_MAX),
  Schema.makeFilter(
    (expression) => /^\S+( \S+){4}$/.test(expression) && Result.isSuccess(Cron.parse(expression)),
    { description: "a 5-field cron expression" }
  )
);

export type CronExpression = typeof CronExpression.Type;

/** An IANA zone name ("America/New_York"), which the rule's wall-clock fields are read in. */
export const ScheduleTimeZone = Schema.String.check(
  Schema.makeFilter(
    (zone) => /^[A-Za-z]/.test(zone) && Option.isSome(DateTime.zoneMakeNamed(zone)),
    { description: "an IANA time zone name" }
  )
);

export type ScheduleTimeZone = typeof ScheduleTimeZone.Type;

/** When it fires: one instant (UTC), or a 5-field cron read in the Schedule's zone. */
export const ScheduleRule = Schema.TaggedUnion({
  Once: { at: Timestamp },
  Cron: { expression: CronExpression },
});

export type ScheduleRule = typeof ScheduleRule.Type;

/**
 * Where a firing's new Agent Session works. A new Worktree's branch is named at each firing,
 * so a repeating Schedule never reuses one; a Review Checkout is never a target.
 */
export const SchedulePlacement = Schema.TaggedUnion({
  InPlace: {},
  NewWorktree: { baseRef: Schema.NullOr(Schema.String) },
  ExistingWorktree: { path: Schema.String },
});

export type SchedulePlacement = typeof SchedulePlacement.Type;

/** The saved start options of New Agent Session; the Workspace is the Schedule's own. */
export const ScheduleStartOptions = Schema.Struct({
  harness: HarnessKind,
  model: Schema.NullOr(ModelId),
  effort: Schema.NullOr(ReasoningEffort),
  /** Daybreak on each session it starts (ADR 0147); absent is off, and only Codex takes it. */
  daybreak: Schema.optionalKey(Schema.Boolean),
  permissionMode: PermissionMode,
  placement: SchedulePlacement,
});

export type ScheduleStartOptions = typeof ScheduleStartOptions.Type;

/** A new Agent Session each firing, or a Turn into the session whose agent made the Schedule. */
export const ScheduleTarget = Schema.TaggedUnion({
  NewSession: { start: ScheduleStartOptions },
  OwnSession: { sessionId: SessionId },
});

export type ScheduleTarget = typeof ScheduleTarget.Type;

/**
 * What a firing may do, settled when the Schedule is made and never widened (ADR 0145).
 * An agent's is its Grants and permission mode as they stood; `held` says how it had `schedule`.
 */
export const ScheduleAuthority = Schema.TaggedUnion({
  User: {},
  Agent: {
    grant: Grant,
    held: Schema.Literals(["once", "session", "workspace"]),
    permissionMode: PermissionMode,
  },
});

export type ScheduleAuthority = typeof ScheduleAuthority.Type;

/** `done`: a one-off that fired, or a repeat past its end. A cancelled Schedule is gone. */
export const ScheduleState = Schema.Literals(["active", "paused", "done"]);

export type ScheduleState = typeof ScheduleState.Type;

/**
 * `requested` by an agent, or by the `user` (only the user resumes or runs it then); three
 * `failures` in a row; its `target` session archived or deleted; `invalid`: it can't be evaluated.
 */
export const SchedulePauseReason = Schema.Literals([
  "requested",
  "user",
  "failures",
  "target",
  "invalid",
]);

export type SchedulePauseReason = typeof SchedulePauseReason.Type;

/** `missed`: past the grace period. `overlap`: the previous firing's session is still Working. */
export const ScheduleSkipReason = Schema.Literals(["missed", "overlap"]);

export type ScheduleSkipReason = typeof ScheduleSkipReason.Type;

/**
 * `start`: the session or Turn could not start. `revoked`: the frozen authority no longer
 * holds. `limit`: the Starter's limit on running sessions. `target`: its session is gone.
 * `interrupted`: the Host restarted while sending it, so whether the agent got it is unknown.
 */
export const ScheduleFailureReason = Schema.Literals([
  "start",
  "revoked",
  "limit",
  "target",
  "interrupted",
]);

export type ScheduleFailureReason = typeof ScheduleFailureReason.Type;

export const ScheduleFiringOutcome = Schema.TaggedUnion({
  /** `turnId` is null while the message waits as a Queued Turn in a Working session. */
  Fired: { sessionId: SessionId, turnId: Schema.NullOr(TurnId) },
  Skipped: { reason: ScheduleSkipReason },
  Failed: { reason: ScheduleFailureReason, detail: FailureDetail },
});

export type ScheduleFiringOutcome = typeof ScheduleFiringOutcome.Type;

/** Absent only on records written before firing identities. */
const firingId = Schema.optionalKey(Schema.NonEmptyString);

/** One occurrence as it went. `missed` counts the earlier occurrences collapsed into it. */
export const ScheduleFiring = Schema.Struct({
  firingId,
  /** The time the rule named; for "run now", when it was asked. */
  scheduledFor: Timestamp,
  at: Timestamp,
  manual: Schema.Boolean,
  missed: nonNegativeInt,
  outcome: ScheduleFiringOutcome,
});

export type ScheduleFiring = typeof ScheduleFiring.Type;

/**
 * A firing the Engine admitted whose message is not yet known to have reached the agent.
 * Older Hosts omitted the firing identity, admitted message and placement and could retry once.
 */
export const ScheduleHandoff = Schema.Struct({
  firingId,
  message: Schema.optionalKey(Schema.NonEmptyString),
  /** Null for a Turn in the existing session; otherwise the concrete placement from admission. */
  placement: Schema.optionalKey(Schema.NullOr(SessionPlacement)),
  scheduledFor: Timestamp,
  manual: Schema.Boolean,
  missed: nonNegativeInt,
  sessionId: SessionId,
  turnId: TurnId,
  /** Always false for new admissions; older Clients require the field. */
  retried: Schema.Boolean,
}).check(
  Schema.makeFilter(
    (h) =>
      h.firingId === undefined
        ? h.message === undefined && h.placement === undefined
        : h.message !== undefined && h.placement !== undefined,
    { description: "a legacy handoff or a firing with its admitted message and placement" }
  )
);

export type ScheduleHandoff = typeof ScheduleHandoff.Type;

type OccurrenceKey = Pick<ScheduleFiring, "firingId" | "scheduledFor" | "manual">;

/** The recovery namespace is disjoint from the `schedule:` / `schedules:` ids of new firings. */
export const scheduleHandoffId = (handoff: ScheduleHandoff): string =>
  handoff.firingId ?? `legacy:${handoff.turnId}`;

/** Only historical unkeyed events use the old tuple; they never settle a newly admitted firing. */
export const sameScheduleFiring = (handoff: ScheduleHandoff, event: OccurrenceKey): boolean =>
  event.firingId === undefined
    ? handoff.firingId === undefined &&
      handoff.scheduledFor === event.scheduledFor &&
      handoff.manual === event.manual
    : scheduleHandoffId(handoff) === event.firingId;

export class Schedule extends Schema.Class<Schedule>("Schedule")({
  id: ScheduleId,
  shortId: ScheduleShortId,
  workspaceId: WorkspaceId,
  message: Schema.NonEmptyString,
  rule: ScheduleRule,
  zone: ScheduleTimeZone,
  /** How late a missed time may still fire; null is unlimited. */
  graceSeconds: Schema.NullOr(nonNegativeInt),
  /** A repeating rule stops after this; null runs until cancelled. */
  endsAt: Schema.NullOr(Timestamp),
  target: ScheduleTarget,
  /** Who made it. Its firings' sessions have the Starter `Schedule`. */
  creator: Starter,
  /** The creating session and its Starters when made, nearest first; empty for the user's. */
  chain: Schema.Array(SessionId),
  authority: ScheduleAuthority,
  state: ScheduleState,
  pauseReason: Schema.NullOr(SchedulePauseReason),
  /** Null when nothing is due: paused, done, or a repeat with no later time before its end. */
  nextFiringAt: Schema.NullOr(Timestamp),
  lastFiring: Schema.NullOr(ScheduleFiring),
  /** Latest scheduled instant of a non-skipped automatic outcome; absent from older rows. */
  lastAutomaticAt: Schema.optionalKey(Timestamp),
  consecutiveFailures: nonNegativeInt,
  createdAt: Timestamp,
  /** Firings handed to the Engine and not yet delivered, oldest first; absent from older Hosts. */
  pending: Schema.Array(ScheduleHandoff).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
    Schema.withConstructorDefault(Effect.succeed([]))
  ),
}) {}

type FiringHistory = Pick<Schedule, "lastAutomaticAt" | "lastFiring">;

/** An old row's last firing can still supply its elapsed floor until a new outcome overwrites it. */
export const lastAutomaticAtOf = ({
  lastAutomaticAt,
  lastFiring,
}: FiringHistory): Timestamp | undefined =>
  lastAutomaticAt ??
  (lastFiring !== null && !lastFiring.manual && !Predicate.isTagged(lastFiring.outcome, "Skipped")
    ? lastFiring.scheduledFor
    : undefined);

/** Outcomes can settle out of order; a historical whole-Schedule edit can lack the field entirely. */
export const carryScheduleAutomaticAt = (
  before: FiringHistory | undefined,
  after: FiringHistory
): Pick<Schedule, "lastAutomaticAt"> => {
  const previous = before === undefined ? undefined : lastAutomaticAtOf(before);
  const candidate = lastAutomaticAtOf(after);

  if (
    previous !== undefined &&
    (candidate === undefined || Date.parse(previous) >= Date.parse(candidate))
  )
    return { lastAutomaticAt: previous };

  return candidate === undefined ? {} : { lastAutomaticAt: candidate };
};

/** The fields changed by a firing's outcome, shared by the Daemon and the Desktop App folds. */
export const settleScheduleFiring = (
  schedule: FiringHistory &
    Pick<Schedule, "pending" | "nextFiringAt" | "state" | "consecutiveFailures">,
  event: OccurrenceKey & Pick<Schedule, "nextFiringAt"> & { readonly missed?: number },
  at: Timestamp,
  outcome: ScheduleFiringOutcome,
  consecutiveFailures = schedule.consecutiveFailures
) => {
  const pending = schedule.pending.filter((handoff) => !sameScheduleFiring(handoff, event));
  const nextFiringAt = event.manual ? schedule.nextFiringAt : event.nextFiringAt;

  const state: ScheduleState =
    schedule.state === "active" && nextFiringAt === null && pending.length === 0
      ? "done"
      : schedule.state;

  const firing = {
    scheduledFor: event.scheduledFor,
    manual: event.manual,
    missed: event.missed ?? 0,
    at,
    outcome,
  };

  const lastFiring: ScheduleFiring =
    event.firingId === undefined ? firing : { ...firing, firingId: event.firingId };

  return {
    pending,
    nextFiringAt,
    state,
    lastFiring,
    consecutiveFailures,
    ...carryScheduleAutomaticAt(schedule, { lastFiring }),
  };
};

/**
 * Host-stream events. Each carries the next firing time, so the fold never evaluates a rule.
 * A null `nextFiringAt` after a firing means nothing further is due.
 */
export const scheduleEventFields = {
  ScheduleCreated: { schedule: Schedule },
  /** The whole Schedule as edited; its firing history is unchanged. */
  ScheduleChanged: { schedule: Schedule },
  SchedulePaused: { scheduleId: ScheduleId, reason: SchedulePauseReason },
  ScheduleResumed: { scheduleId: ScheduleId, nextFiringAt: Schema.NullOr(Timestamp) },
  ScheduleCancelled: {
    scheduleId: ScheduleId,
    /** Pending firings cleared by this cancellation. Absent only on events from older Hosts. */
    clearedFiringIds: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  },
  /** Committed with the Engine's admission of the firing's Turn; an outcome event settles it. */
  ScheduleHandedOff: {
    scheduleId: ScheduleId,
    handoff: ScheduleHandoff,
    nextFiringAt: Schema.NullOr(Timestamp),
  },
  ScheduleFired: {
    firingId,
    scheduleId: ScheduleId,
    scheduledFor: Timestamp,
    manual: Schema.Boolean,
    missed: nonNegativeInt,
    sessionId: SessionId,
    turnId: Schema.NullOr(TurnId),
    nextFiringAt: Schema.NullOr(Timestamp),
  },
  ScheduleSkipped: {
    firingId,
    manual: Schema.Boolean.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(false)),
      Schema.withConstructorDefault(Effect.succeed(false))
    ),
    scheduleId: ScheduleId,
    scheduledFor: Timestamp,
    missed: nonNegativeInt,
    reason: ScheduleSkipReason,
    nextFiringAt: Schema.NullOr(Timestamp),
  },
  ScheduleFailed: {
    firingId,
    scheduleId: ScheduleId,
    scheduledFor: Timestamp,
    manual: Schema.Boolean,
    reason: ScheduleFailureReason,
    detail: FailureDetail,
    consecutiveFailures: nonNegativeInt,
    nextFiringAt: Schema.NullOr(Timestamp),
  },
} as const;

export const SCHEDULE_EVENT_TAGS = [
  "ScheduleCreated",
  "ScheduleChanged",
  "SchedulePaused",
  "ScheduleResumed",
  "ScheduleCancelled",
  "ScheduleHandedOff",
  "ScheduleFired",
  "ScheduleSkipped",
  "ScheduleFailed",
] as const satisfies ReadonlyArray<keyof typeof scheduleEventFields>;

// ── Refusals ────────────────────────────────────────────────────────────────

/** `E-SCHEDULE-TIME`: the time, cron, zone, end or grace can't be used; `message` says why. */
export class ScheduleTimeInvalid extends Schema.TaggedError<ScheduleTimeInvalid>()(
  "ScheduleTimeInvalid",
  { field: Schema.Literals(["at", "cron", "timezone", "end", "grace"]), message: Schema.String }
) {}

/** `E-SCHEDULE-TOO-OFTEN`: the rule repeats more often than `minimumMinutes`. */
export class ScheduleTooOften extends Schema.TaggedError<ScheduleTooOften>()("ScheduleTooOften", {
  minimumMinutes: Schema.Int,
}) {
  override get message(): string {
    return `A Schedule can repeat every ${this.minimumMinutes} minutes at most.`;
  }
}

/** `E-SCHEDULE-LIMIT`: the caller's Starter chain already holds `limit` active or paused Schedules. */
export class ScheduleLimit extends Schema.TaggedError<ScheduleLimit>()("ScheduleLimit", {
  limit: Schema.Int,
}) {
  override get message(): string {
    return `This session and its Starters already have ${this.limit} active or paused Schedules.`;
  }
}

/** `E-SCHEDULE-UNKNOWN`: no Schedule with this id or short id that the caller may see. */
export class ScheduleUnknown extends Schema.TaggedError<ScheduleUnknown>()("ScheduleUnknown", {
  id: Schema.String,
}) {
  override get message(): string {
    return `There is no Schedule ${this.id}.`;
  }
}

/** No Harness is ready to read a time from words; presets and exact rules still work. */
export class ScheduleTimeReaderUnavailable extends Schema.TaggedError<ScheduleTimeReaderUnavailable>()(
  "ScheduleTimeReaderUnavailable",
  { message: Schema.String }
) {}

export const SCHEDULE_ERROR_CODES = {
  ScheduleTimeInvalid: "E-SCHEDULE-TIME",
  ScheduleTooOften: "E-SCHEDULE-TOO-OFTEN",
  ScheduleLimit: "E-SCHEDULE-LIMIT",
  ScheduleUnknown: "E-SCHEDULE-UNKNOWN",
} as const;

// ── Host Settings ───────────────────────────────────────────────────────────

export const SCHEDULE_AGENT_LIMIT_KEY = "schedules.agentLimit";

export const ScheduleAgentLimit = setting(nonNegativeInt, {
  description:
    "Most active or paused Schedules the agents of one Starter chain may hold; the user's own are not counted. Only the user can change it.",
  default: DEFAULT_SCHEDULE_AGENT_LIMIT,
  userOnly: true,
});

/** The Harness, Model and effort that read a time from words. */
export const ScheduleTimeReaderChoice = Schema.Struct({
  harness: HarnessKind,
  model: Schema.NullOr(ModelId),
  effort: Schema.NullOr(ReasoningEffort),
});

export type ScheduleTimeReaderChoice = typeof ScheduleTimeReaderChoice.Type;

export const SCHEDULE_TIME_READER_KEY = "schedules.timeReader";

/** Null picks the first ready of `AUTO_SCHEDULE_TIME_READERS` on the Daemon. */
export const ScheduleTimeReaderSetting = setting(Schema.NullOr(ScheduleTimeReaderChoice), {
  description:
    "Harness, model and effort that read a Schedule's time from plain words; null picks an available harness.",
  default: null,
});

/** The automatic choices, first ready wins: the same as Suggested Reply's, kept in step. */
export const AUTO_SCHEDULE_TIME_READERS: ReadonlyArray<ScheduleTimeReaderChoice> =
  AUTO_SUGGESTED_REPLY_FALLBACKS.map(({ harness, model, effort }) => ({ harness, model, effort }));

// ── RPCs ────────────────────────────────────────────────────────────────────

/** A new Schedule's id: letters, digits and `._:-`, never the shape of a short id (`s3`). */
export const NewScheduleId = ScheduleId.check(
  Schema.isMaxLength(SCHEDULE_ID_MAX),
  Schema.makeFilter((id) => /^[A-Za-z0-9][\w.:-]*$/.test(id) && !/^s\d+$/.test(id), {
    description: "a Schedule id that is not a short id",
  })
);

/**
 * A base ref git reads as a ref name, never an option: `git check-ref-format`'s rules with one
 * level allowed (`HEAD`, a commit, `origin/main`), and no leading `-`.
 */
export const isScheduleBaseRef = (ref: string): boolean =>
  ref.length > 0 &&
  ref.length <= SCHEDULE_PATH_MAX &&
  !ref.startsWith("-") &&
  ref !== "@" &&
  // oxlint-disable-next-line no-control-regex -- git refuses control characters in a ref name.
  !/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|^\/|\/$|\.$/.test(ref) &&
  ref.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));

const placementWithin = (placement: SchedulePlacement) =>
  Match.valueTags(placement, {
    InPlace: () => true,
    NewWorktree: ({ baseRef }) => baseRef === null || isScheduleBaseRef(baseRef),
    ExistingWorktree: ({ path }) => path.length <= SCHEDULE_PATH_MAX,
  });

/** A target whose Worktree base ref is a ref name and whose path fits `SCHEDULE_PATH_MAX`. */
const TargetInput = ScheduleTarget.check(
  Schema.makeFilter(
    (target) =>
      !Predicate.isTagged(target, "NewSession") || placementWithin(target.start.placement),
    {
      description:
        "a Worktree base ref git reads as a ref name (no leading -), or a path of at most 4096 characters",
    }
  )
);

/** `scheduleId` is the caller's choice, so a retried create makes one Schedule. */
export const ScheduleCreateInput = Schema.Struct({
  scheduleId: NewScheduleId,
  workspaceId: WorkspaceId,
  message: ScheduleMessage,
  rule: ScheduleRule,
  zone: ScheduleTimeZone,
  /** Left out: an hour for a repeating rule, unlimited for a one-off. At most a year and a day. */
  graceSeconds: Schema.optionalKey(Schema.NullOr(GraceSeconds)),
  endsAt: Schema.optionalKey(Schema.NullOr(Timestamp)),
  target: TargetInput,
});

export type ScheduleCreateInput = typeof ScheduleCreateInput.Type;

/** Only the fields given change. */
export const ScheduleChangeInput = Schema.Struct({
  scheduleId: ScheduleId.check(Schema.isMaxLength(SCHEDULE_ID_MAX)),
  message: Schema.optionalKey(ScheduleMessage),
  rule: Schema.optionalKey(ScheduleRule),
  zone: Schema.optionalKey(ScheduleTimeZone),
  graceSeconds: Schema.optionalKey(Schema.NullOr(GraceSeconds)),
  endsAt: Schema.optionalKey(Schema.NullOr(Timestamp)),
  target: Schema.optionalKey(TargetInput),
});

export type ScheduleChangeInput = typeof ScheduleChangeInput.Type;

/** `sequence` is the Host sequence the list is current to; later `Schedule*` events follow it. */
export const ScheduleList = Schema.Struct({
  schedules: Schema.Array(Schedule),
  sequence: Sequence,
});

export type ScheduleList = typeof ScheduleList.Type;

export const SCHEDULE_WORDS_MAX = 200;

/** What the small model made of the words: a rule with its reading, or nothing usable. */
export const ScheduleTimeReading = Schema.TaggedUnion({
  Read: {
    rule: ScheduleRule,
    zone: ScheduleTimeZone,
    /** The rule in words, shown back before saving: "Sundays at 12:00". */
    reading: Schema.NonEmptyString,
    nextFiringAt: Timestamp,
  },
  Unreadable: {},
});

export type ScheduleTimeReading = typeof ScheduleTimeReading.Type;

/** The caller's id for one change: a retry with it, even after a Daemon restart, replays the outcome. */
const request = { commandId: CommandId };

const one = { scheduleId: ScheduleId.check(Schema.isMaxLength(SCHEDULE_ID_MAX)), ...request };

export const CreateSchedule = Rpc.make("schedules.create", {
  payload: { ...ScheduleCreateInput.fields, ...request },
  success: Schedule,
  error: Schema.Union([
    ScheduleTimeInvalid,
    ScheduleTooOften,
    ScheduleLimit,
    NotFound,
    NotGranted,
    Unsupported,
  ]),
});

export const ChangeSchedule = Rpc.make("schedules.change", {
  payload: { ...ScheduleChangeInput.fields, ...request },
  success: Schedule,
  error: Schema.Union([
    ScheduleUnknown,
    ScheduleTimeInvalid,
    ScheduleTooOften,
    NotFound,
    NotGranted,
    Unsupported,
  ]),
});

export const PauseSchedule = Rpc.make("schedules.pause", {
  payload: one,
  success: Schedule,
  error: Schema.Union([ScheduleUnknown, NotGranted, Unsupported]),
});

/** Active again, so an agent's counts against its limit again. */
export const ResumeSchedule = Rpc.make("schedules.resume", {
  payload: one,
  success: Schedule,
  error: Schema.Union([
    ScheduleUnknown,
    ScheduleTimeInvalid,
    ScheduleLimit,
    NotGranted,
    Unsupported,
  ]),
});

export const CancelSchedule = Rpc.make("schedules.cancel", {
  payload: one,
  error: Schema.Union([ScheduleUnknown, NotGranted, Unsupported]),
});

/** Fires now, whatever its state; how it went is the returned Schedule's `lastFiring`. */
export const RunScheduleNow = Rpc.make("schedules.runNow", {
  payload: one,
  success: Schedule,
  error: Schema.Union([ScheduleUnknown, NotGranted, Unsupported]),
});

/** The Schedules the caller may see, in one Workspace or all of them. */
export const ListSchedules = Rpc.make("schedules.list", {
  payload: { workspaceId: Schema.optionalKey(WorkspaceId) },
  success: ScheduleList,
  error: Schema.Union([NotGranted, Unsupported]),
});

/** Reads plain words as a rule once; nothing is saved and no model is asked at fire time. */
export const ReadScheduleTime = Rpc.make("schedules.readTime", {
  payload: {
    words: Schema.NonEmptyString.check(Schema.isMaxLength(SCHEDULE_WORDS_MAX)),
    zone: ScheduleTimeZone,
  },
  success: ScheduleTimeReading,
  error: Schema.Union([ScheduleTooOften, ScheduleTimeReaderUnavailable, NotGranted, Unsupported]),
});

export class ScheduleRpcs extends RpcGroup.make(
  CreateSchedule,
  ChangeSchedule,
  PauseSchedule,
  ResumeSchedule,
  CancelSchedule,
  RunScheduleNow,
  ListSchedules,
  ReadScheduleTime
) {}
