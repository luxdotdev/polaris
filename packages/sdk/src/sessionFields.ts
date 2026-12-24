/**
 * What one event changes on an Agent Session, as the Daemon's read model folds it
 * (`apps/daemon/src/store/model.ts`); `parity.test.ts` holds the two together.
 */
import {
  type AgentSession,
  type DomainEvent,
  harnessTriggered,
  type Turn,
  watchTriggered,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";

/** An Agent Session as plain data: the SDK's views copy and patch it. */
export type Session = { readonly [K in keyof AgentSession]: AgentSession[K] };

/** What the feed has shown of a session's Turns, which not every change can do without. */
export interface KnownTurns {
  readonly latestTurnId?: string | undefined;
  readonly acceptedUserTurn?: (turnId: string) => number | null | undefined;
}

type Change = (session: Session, known: KnownTurns) => Partial<Session>;

const fields =
  (changes: Partial<Session>): Change =>
  () =>
    changes;

const touched = fields({});

const started =
  (turn: Turn): Change =>
  (session) => {
    const current = session.currentUserTurn;

    const harness = harnessTriggered(turn.trigger) || turn.idleCompaction === true;

    return {
      turnCount: Math.max(session.turnCount, turn.index + 1),
      currentUserTurn:
        current !== null && current !== undefined && harness
          ? current
          : { turnId: turn.id, number: (current?.number ?? 0) + 1, startedAt: turn.startedAt },
      backgroundReportsPending: false,
      suggestedReply: null,
    };
  };

const ended =
  (turn: Turn): Change =>
  (session) => {
    const changes = { turnCount: Math.max(session.turnCount, turn.index + 1) };

    // Idle compaction's Turn leaves the reply the user last read.
    if (turn.idleCompaction === true) return changes;

    return {
      ...changes,
      lastReplyPreview: watchTriggered(turn.trigger) ? null : turn.replyPreview,
    };
  };

const changeOf = (event: DomainEvent): Change | null =>
  Match.value(event).pipe(
    Match.tags({
      SessionStateChanged:
        ({ state, reason, resetsAt, fiveHourLimitAt }): Change =>
        (session) => ({
          state,
          lastError: state === "failed" ? reason : session.lastError,
          limitResetsAt: state === "limited" ? (resetsAt ?? null) : null,
          fiveHourLimitAt: state === "limited" ? fiveHourLimitAt : undefined,
        }),
      // A workspace-scoped one changes the Workspace, not the session.
      SessionGrantRemembered: ({ scope, kind }) =>
        scope === "session"
          ? (session: Session) => ({ grant: [...new Set([...session.grant, kind])] })
          : null,
      SessionStartLimitChanged: ({ limit }) => fields({ startLimit: limit }),
      SessionRenamed: ({ title }) => fields({ title }),
      SessionPinned: ({ pinnedAt }) => fields({ pinnedAt }),
      SessionResumeAtResetChanged: ({ resumeAtReset }) => fields({ resumeAtReset }),
      SessionCursorUpdated: ({ harnessCursor }) => fields({ harnessCursor }),
      SessionPermissionModeChanged: ({ permissionMode }) => fields({ permissionMode }),
      SessionModelChanged:
        ({ model, effort, serviceTier, daybreak }): Change =>
        (session) => ({
          model,
          effort,
          serviceTier: serviceTier ?? session.serviceTier,
          daybreak: daybreak ?? session.daybreak,
        }),
      SessionSetupChanged: ({ setup }) => fields({ worktreeSetup: setup }),
      SessionContextUsed: ({ usage }) => fields({ contextUsage: usage }),
      SessionCompacted: ({ compaction }) => fields({ lastCompaction: compaction }),
      SessionReplySuggested:
        ({ reply }): Change =>
        (_session, { latestTurnId }) =>
          latestTurnId === undefined || latestTurnId === reply.turnId
            ? { suggestedReply: reply }
            : {},
      SessionChildStopChanged:
        ({ pending }): Change =>
        ({ subagent }) =>
          subagent === undefined ? {} : { subagent: { ...subagent, stopPending: pending } },
      SessionBackgroundTasksChanged: ({ tasks, reportsPending }) =>
        fields({ backgroundTasks: tasks, backgroundReportsPending: reportsPending }),
      TurnStarted: ({ turn }) => started(turn),
      TurnEnded: ({ turn }) => ended(turn),
      TurnsAccepted:
        ({ throughIndex, throughUserTurn, throughTurnId }): Change =>
        (_session, known) => ({
          acceptedThroughIndex: throughIndex,
          acceptedThroughUserTurn:
            throughUserTurn ?? known.acceptedUserTurn?.(throughTurnId) ?? null,
        }),
      SessionPullRequestLinked: ({ pullRequest }) => fields({ pullRequest }),
      TurnsReverted: () => touched,
      InterruptRequested: () => touched,
      InterruptUnconfirmed: () => touched,
      CheckpointRecorded: () => touched,
      ApprovalRequested: () => touched,
      ApprovalResolved: () => touched,
      ApprovalWithdrawn: () => touched,
      SubagentStarted: () => touched,
      SubagentEnded: () => touched,
    }),
    Match.orElse(() => null)
  );

/** The session an event is about; null for the Host's and others'. */
export const eventSessionId = (event: DomainEvent): string | null =>
  Match.value(event).pipe(
    Match.tags({
      TurnStarted: ({ turn }) => turn.sessionId,
      TurnEnded: ({ turn }) => turn.sessionId,
      ApprovalRequested: ({ request }) => request.sessionId,
      SubagentStarted: ({ subagent }) => subagent.sessionId,
      SubagentEnded: ({ subagent }) => subagent.sessionId,
    }),
    Match.orElse((other) => ("sessionId" in other ? (other.sessionId ?? null) : null))
  );

/** `session` after `event`; the same object when the Daemon's wouldn't change either. */
export const foldSessionFields = (
  session: Session,
  event: DomainEvent,
  at: string,
  known: KnownTurns = {}
): Session => {
  const change = changeOf(event);

  if (change === null) return session;
  const next = { ...session, ...change(session, known), updatedAt: at };

  // The Daemon stamps this one with the event's own time.
  return Predicate.isTagged(event, "SessionBackgroundTasksChanged")
    ? { ...next, backgroundChangedAt: at }
    : next;
};
