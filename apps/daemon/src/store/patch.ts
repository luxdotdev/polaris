/** Copies of a session or a Turn with some fields changed, for the fold and the deciders. */
import { Result } from "effect";
import {
  type DomainEvent,
  isLegacyDaybreakId,
  normalizeDaybreak,
  AgentSession,
  QueuedTurn,
  Turn,
} from "@polaris/protocol";

export type SessionPatch = Partial<typeof AgentSession.Type>;

export const childStopPatch = ({ subagent }: AgentSession, stopPending: boolean): SessionPatch =>
  subagent === undefined ? {} : { subagent: { ...subagent, stopPending } };

/** A copy of `session` with `patch` applied. */
export const patchSession = (session: AgentSession, patch: SessionPatch): AgentSession => {
  const fields = {
    starter: session.starter,
    grant: session.grant,
    startLimit: session.startLimit,
    id: session.id,
    workspaceId: session.workspaceId,
    harness: session.harness,
    title: session.title,
    cwd: session.cwd,
    worktreeId: session.worktreeId,
    state: session.state,
    permissionMode: session.permissionMode,
    model: session.model,
    daybreak: session.daybreak,
    effort: session.effort,
    serviceTier: session.serviceTier,
    celestial: session.celestial,
    parentSessionId: session.parentSessionId,
    forkedFromTurnId: session.forkedFromTurnId,
    harnessCursor: session.harnessCursor,
    turnCount: session.turnCount,
    currentUserTurn: session.currentUserTurn,
    lastReplyPreview: session.lastReplyPreview,
    contextUsage: session.contextUsage,
    lastCompaction: session.lastCompaction,
    suggestedReply: session.suggestedReply,
    backgroundTasks: session.backgroundTasks,
    backgroundChangedAt: session.backgroundChangedAt,
    backgroundReportsPending: session.backgroundReportsPending,
    worktreeSetup: session.worktreeSetup,
    lastError: session.lastError,
    acceptedThroughIndex: session.acceptedThroughIndex,
    acceptedThroughUserTurn: session.acceptedThroughUserTurn,
    pullRequest: session.pullRequest,
    origin: session.origin,
    reviewSubject: session.reviewSubject,
    worker: session.worker,
    pinnedAt: session.pinnedAt,
    limitResetsAt: session.limitResetsAt,
    fiveHourLimitAt: session.fiveHourLimitAt,
    resumeAtReset: session.resumeAtReset,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...patch,
  };

  return new AgentSession(
    session.subagent === undefined ? fields : { subagent: session.subagent, ...fields }
  );
};

export type TurnPatch = Partial<typeof Turn.Type>;

/** Preserve the original TurnStarted stamp, including omission in a legacy log. */
export const withTurnAttempt = (turn: Turn, owner: Turn["workerAttemptId"]): Turn => {
  if (turn.workerAttemptId === owner) return turn;
  const { workerAttemptId: _previous, ...fields } = turn;

  return new Turn(owner === undefined ? fields : { ...fields, workerAttemptId: owner });
};

/** A copy of `turn` with `patch` applied. */
/** `commentIds` is an optional key: it is kept only when the Turn has it. */
export const patchTurn = (turn: Turn, patch: TurnPatch): Turn => {
  const fields = {
    id: turn.id,
    sessionId: turn.sessionId,
    index: turn.index,
    prompt: turn.prompt,
    trigger: turn.trigger,
    userTurnNumber: turn.userTurnNumber,
    replyPreview: turn.replyPreview,
    attachments: turn.attachments,
    model: turn.model,
    effort: turn.effort,
    serviceTier: turn.serviceTier,
    daybreak: turn.daybreak,
    status: turn.status,
    feedback: turn.feedback,
    actor: turn.actor,
    shellCommand: turn.shellCommand,
    idleCompaction: turn.idleCompaction,
    checkpointBefore: turn.checkpointBefore,
    checkpointAfter: turn.checkpointAfter,
    checkpointAfterCommit: turn.checkpointAfterCommit,
    interruptRequestedAt: turn.interruptRequestedAt,
    interruptUnconfirmedAt: turn.interruptUnconfirmedAt,
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
  };

  const recovery =
    turn.finalWatchInterrupted === undefined
      ? fields
      : { ...fields, finalWatchInterrupted: turn.finalWatchInterrupted };

  const next =
    turn.commentIds === undefined
      ? { ...recovery, ...patch }
      : { ...recovery, commentIds: turn.commentIds, ...patch };

  return new Turn(
    turn.workerAttemptId === undefined || patch.workerAttemptId !== undefined
      ? next
      : { ...next, workerAttemptId: turn.workerAttemptId }
  );
};

/** A copy of `queued` with `patch` applied; a queued `SendFeedback`'s Comments are kept. */
export const patchQueuedTurn = (
  queued: QueuedTurn,
  patch: Partial<typeof QueuedTurn.Type>
): QueuedTurn => {
  const fields = {
    id: queued.id,
    sessionId: queued.sessionId,
    prompt: queued.prompt,
    attachments: queued.attachments,
    actor: queued.actor,
    queuedAt: queued.queuedAt,
    editedAt: queued.editedAt,
    approves: queued.approves,
    feedback: queued.feedback,
  };

  return new QueuedTurn(
    queued.commentIds === undefined
      ? { ...fields, ...patch }
      : { ...fields, commentIds: queued.commentIds, ...patch }
  );
};

// Fold retired picks into the session, not historical Turns: Usage prices those by their original id.
const replayPick = (harness: string, model: string | null, daybreak: boolean) => {
  if (harness !== "codex")
    return { model, daybreak: daybreak && (model === null || !isLegacyDaybreakId(model)) };
  const pick = normalizeDaybreak({ model, daybreak });

  return Result.isSuccess(pick) ? pick.success : { model, daybreak };
};

export const createdSession = (session: AgentSession, starter: AgentSession["starter"]) =>
  patchSession(session, {
    starter,
    ...replayPick(session.harness, session.model, session.daybreak),
  });

export const changedModel = (
  session: AgentSession,
  event: Extract<DomainEvent, { _tag: "SessionModelChanged" }>
): SessionPatch => ({
  ...replayPick(session.harness, event.model, event.daybreak ?? session.daybreak),
  effort: event.effort,
  serviceTier: event.serviceTier ?? session.serviceTier,
});
