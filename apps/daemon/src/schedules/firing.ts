/**
 * One firing (ADR 0145): what stops it before it starts (overlap, its target gone), the
 * command it sends through the Engine, and the events that record how it went.
 */
import { createHash } from "node:crypto";
import {
  Actor,
  Command,
  CommandId,
  DomainEvent,
  SCHEDULE_FAILURE_DETAIL_MAX,
  SCHEDULE_FAILURE_LIMIT,
  type Schedule,
  type ScheduleFailureReason,
  type ScheduleStartOptions,
  SessionId,
  SessionPlacement,
  Starter,
  type Timestamp,
  type TurnId,
} from "@polaris/protocol";
import { Effect, Match, Predicate } from "effect";
import type { Dispatch } from "../engine/dispatch.ts";
import { type ReadModel, workingTurn } from "../store/model.ts";
import { iso } from "./time.ts";

export interface Firing {
  readonly schedule: Schedule;
  /** The occurrence, or when "run now" was asked. */
  readonly scheduledFor: number;
  readonly missed: number;
  readonly manual: boolean;
  /** The caller's command id of a "run now"; a retry with it reuses the same session start. */
  readonly request?: CommandId | undefined;
}

export type FiringOutcome =
  | { readonly kind: "fired"; readonly sessionId: SessionId; readonly turnId: TurnId | null }
  | { readonly kind: "overlap" }
  /** Past its grace period: never sent. */
  | { readonly kind: "missed" }
  | {
      readonly kind: "failed";
      readonly reason: ScheduleFailureReason;
      readonly detail: string;
    };

/** The Schedule was changed, paused or cancelled, or stopped being due, before the firing's commit. */
export interface Stale {
  readonly kind: "stale";
}

export const STALE: Stale = { kind: "stale" };

/** What the commit that starts or queues the Turn finds: an outcome that stops it, stale, or null. */
export type Recheck = (model: ReadModel) => FiringOutcome | Stale | null;

const failed = (reason: ScheduleFailureReason, detail: string): FiringOutcome => ({
  kind: "failed",
  reason,
  detail,
});

/** A failure's detail cut to what the protocol records. */
const recordedDetail = (detail: string) =>
  detail.length > SCHEDULE_FAILURE_DETAIL_MAX
    ? `${detail.slice(0, SCHEDULE_FAILURE_DETAIL_MAX - 1)}…`
    : detail;

/** The command id of a firing: the same occurrence after a restart is the same command. */
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** The receipt a caller's command id is kept under: its own namespace, hashed so no id is reserved. */
export const requestReceipt = (commandId: CommandId): CommandId =>
  CommandId.make(`schedules:${digest(commandId).slice(0, 32)}`);

export const commandIdOf = ({ schedule, scheduledFor, manual, request }: Firing): CommandId =>
  request === undefined
    ? CommandId.make(`schedule:${schedule.id}:${manual ? "now:" : ""}${iso(scheduledFor)}`)
    : CommandId.make(`schedule:${schedule.id}:run:${digest(request).slice(0, 32)}`);

/** A new session's id, derived from its firing so a retried start is the same session. */
export const sessionIdOf = (firing: Firing): SessionId => {
  const hex = digest(commandIdOf(firing));

  return SessionId.make(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
  );
};

/**
 * A session this Schedule started still has a Turn in flight. Read from the sessions' Starter,
 * not the last outcome, so a skip in between doesn't hide the session still Working.
 */
const overlaps = (model: ReadModel, schedule: Schedule): boolean => {
  for (const record of model.sessions.values()) {
    const { starter } = record.session;

    if (
      Predicate.isTagged(starter, "Schedule") &&
      starter.scheduleId === schedule.id &&
      workingTurn(record) !== undefined
    )
      return true;
  }

  return false;
};

const targetGone = (model: ReadModel, schedule: Schedule): string | null =>
  Match.valueTags(schedule.target, {
    NewSession: () =>
      model.workspaces.has(schedule.workspaceId) ? null : "Its Workspace was removed.",
    OwnSession: ({ sessionId }) => {
      const session = model.sessions.get(sessionId)?.session;

      if (session === undefined) return "Its session was deleted.";

      return session.state === "archived" ? "Its session is Archived." : null;
    },
  });

/** What stops a firing before anything is sent, or null; a "run now" never overlaps. */
export const preflight = (model: ReadModel, firing: Firing): FiringOutcome | null => {
  const { schedule } = firing;

  if (
    !firing.manual &&
    Predicate.isTagged(schedule.target, "NewSession") &&
    overlaps(model, schedule)
  )
    return { kind: "overlap" };
  const gone = targetGone(model, schedule);

  return gone === null ? null : failed("target", gone);
};

const compact = (millis: number) => iso(millis).replace(/[-:]/g, "").slice(0, 13);

/** A new Worktree's branch: its time, and its command id so only a retry reuses it. */
export const branchOf = (firing: Firing): string =>
  `schedule/${firing.schedule.shortId}-${compact(firing.scheduledFor)}-${digest(commandIdOf(firing)).slice(0, 8)}`;

const placementOf = (start: ScheduleStartOptions, firing: Firing): SessionPlacement =>
  Match.valueTags(start.placement, {
    InPlace: () => SessionPlacement.cases.InPlace.make({}),
    NewWorktree: ({ baseRef }) =>
      SessionPlacement.cases.NewWorktree.make({
        branch: branchOf(firing),
        baseRef,
      }),
    ExistingWorktree: ({ path }) => SessionPlacement.cases.ExistingWorktree.make({ path }),
  });

const startCommand = (firing: Firing, start: ScheduleStartOptions) =>
  Command.cases.StartSession.make({
    sessionId: sessionIdOf(firing),
    workspaceId: firing.schedule.workspaceId,
    harness: start.harness,
    placement: placementOf(start, firing),
    permissionMode: start.permissionMode,
    model: start.model,
    effort: start.effort,
    serviceTier: null,
    prompt: firing.schedule.message,
    attachments: [],
  });

/** A follow-up in the creator's session: it queues behind a Turn in flight, and wakes a Dormant one. */
const sendCommand = (firing: Firing, sessionId: SessionId) =>
  Command.cases.SendTurn.make({
    sessionId,
    prompt: firing.schedule.message,
    attachments: [],
    queue: true,
  });

const turnIds = (model: ReadModel, sessionId: SessionId) =>
  new Set(model.sessions.get(sessionId)?.turns.map((turn) => turn.id));

/** The Turn the firing started: one that wasn't there before; none while it waits queued. */
const startedTurn = (before: ReadonlySet<TurnId>, model: ReadModel, sessionId: SessionId) =>
  model.sessions.get(sessionId)?.turns.find((turn) => !before.has(turn.id))?.id ?? null;

/**
 * Sends the firing through the Engine as the Schedule: a new session, or a Turn into the
 * creator's. `recheck` runs inside the Engine's commit, so what it reads can't change before it.
 */
export const dispatchFiring = (
  dispatch: Dispatch,
  readModel: Effect.Effect<ReadModel>,
  firing: Firing,
  recheck: Recheck
): Effect.Effect<FiringOutcome | Stale> => {
  const { schedule } = firing;
  let stopped: FiringOutcome | Stale | null = null;

  const admit = (model: ReadModel) => {
    stopped = recheck(model);

    return stopped === null ? null : `Schedule ${schedule.shortId} no longer fires now.`;
  };

  const [sessionId, command] = Match.valueTags(schedule.target, {
    NewSession: ({ start }) => [sessionIdOf(firing), startCommand(firing, start)] as const,
    OwnSession: ({ sessionId: own }) => [own, sendCommand(firing, own)] as const,
  });

  return Effect.gen(function* () {
    const before = turnIds(yield* readModel, sessionId);
    yield* dispatch({
      commandId: commandIdOf(firing),
      command,
      deviceLabel: `Schedule ${schedule.shortId}`,
      actor: Actor.cases.Schedule.make({
        scheduleId: schedule.id,
        scheduledFor: iso(firing.scheduledFor),
      }),
      starter: Starter.cases.Schedule.make({ scheduleId: schedule.id }),
      admit,
    });

    return {
      kind: "fired",
      sessionId,
      turnId: startedTurn(before, yield* readModel, sessionId),
    } satisfies FiringOutcome;
  }).pipe(Effect.catch((error) => Effect.succeed(stopped ?? failed("start", error.message))));
};

/**
 * The events recording `outcome` on `schedule` as it is now. `next` is the firing after; a
 * third failure in a row, or a target that is gone, also pauses it.
 */
export const outcomeEvents = (
  schedule: Schedule,
  firing: Firing,
  outcome: FiringOutcome,
  next: Timestamp | null
): ReadonlyArray<DomainEvent> => {
  const base = {
    scheduleId: schedule.id,
    scheduledFor: iso(firing.scheduledFor),
    nextFiringAt: next,
  };

  if (outcome.kind === "fired")
    return [
      DomainEvent.cases.ScheduleFired.make({
        ...base,
        manual: firing.manual,
        missed: firing.missed,
        sessionId: outcome.sessionId,
        turnId: outcome.turnId,
      }),
    ];

  if (outcome.kind === "overlap" || outcome.kind === "missed")
    return [
      DomainEvent.cases.ScheduleSkipped.make({
        ...base,
        missed: firing.missed,
        reason: outcome.kind,
      }),
    ];
  const consecutiveFailures = schedule.consecutiveFailures + 1;

  const failure = DomainEvent.cases.ScheduleFailed.make({
    ...base,
    manual: firing.manual,
    reason: outcome.reason,
    detail: recordedDetail(outcome.detail),
    consecutiveFailures,
  });

  const pause =
    outcome.reason === "target"
      ? "target"
      : consecutiveFailures >= SCHEDULE_FAILURE_LIMIT
        ? "failures"
        : null;

  // Only an active Schedule pauses: a done or paused one has no firing left to stop.
  return pause === null || schedule.state !== "active"
    ? [failure]
    : [failure, DomainEvent.cases.SchedulePaused.make({ scheduleId: schedule.id, reason: pause })];
};
