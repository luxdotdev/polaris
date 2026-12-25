/**
 * The in-memory read model: the current state of every Workspace, Worktree
 * and Agent Session on this Host, as a pure fold over `EventEnvelope`s.
 *
 * The decider validates commands against it, the stream snapshots are built
 * from it, and the SQL projection tables persist it (see `projection.ts`).
 * Turn items are the exception: they only live in SQL, and so do all but
 * the most recent `RECENT_TURNS` Turns of each session, so a long history
 * does not stay resident. Older Turns are finished and never change; read
 * them with `EventStore.readTurns`.
 */
import {
  type Actor,
  type AgentSession,
  type Aside,
  type AsideEvent,
  type ConstellationId,
  type ApprovalRequest,
  type Comment,
  type CommentId,
  type QueuedTurn,
  DomainEvent,
  type EventEnvelope,
  continuesUserTurn,
  type RequestId,
  type ReviewCheckout,
  type ReviewCheckoutId,
  type SessionId,
  type Subagent,
  type SubagentId,
  type Turn,
  type TurnId,
  type Workspace,
  type WorkspaceId,
  withWorkspace,
  type Worktree,
  type WorktreeId,
  watchTriggered,
} from "@polaris/protocol";

import { emptyResources, foldResources, type ResourcesModel } from "../resources/model.ts";

import { pickCelestial } from "./celestial.ts";
import { withAsideEvent } from "./asides.ts";
import { carriedBy, type CommentEvent, foldComment } from "./comments.ts";
import { foldQueuedTurn, leftQueue, type QueuedTurnEvent } from "./queuedTurns.ts";
import { foldConstellation, graphEvent, type ConstellationRecord } from "./constellation.ts";
import { purgeWorkspace } from "./removal.ts";
import {
  foldVulnerabilities,
  type VulnerabilityBooks,
  type VulnerabilityEvent,
} from "./vulnerabilities.ts";
import { eachScheduleEvent } from "../schedules/eventTags.ts";
import { type ScheduleBook, scheduleReducer } from "../schedules/fold.ts";
import { foldHarnessQuestions, foldEndedLeadTurn, foldReopenedLeadTurn } from "./navigatorWatch.ts";
import { replyPreview } from "./replyPreview.ts";
import { markSeen, unseenAfter } from "./unseen.ts";
import { replyText, userTurnAfter } from "./userTurns.ts";
import {
  childStopPatch,
  patchSession,
  patchTurn,
  createdSession,
  changedModel,
  withTurnAttempt,
  type SessionPatch,
} from "./patch.ts";

export {
  patchQueuedTurn,
  patchSession,
  patchTurn,
  type SessionPatch,
  type TurnPatch,
} from "./patch.ts";

export interface SessionRecord {
  readonly session: AgentSession;
  /** Set once the user renames the session; Harness title suggestions are then ignored. */
  readonly titleLocked: boolean;
  /** The seat that owned the Turn entering Limited, retained until the next Session State. */
  readonly limitResetSeat?: string | null;
  /**
   * The most recent Turns (at most `RECENT_TURNS`), ordered by `index`. The
   * session's `turnCount` counts all of them; older ones are in SQL.
   */
  readonly turns: ReadonlyArray<Turn>;
  /** A reply item whose text could not produce a preview; only the current Turn matters. */
  readonly unpreviewedReply?: TurnId | undefined;
  readonly pending: ReadonlyMap<RequestId, ApprovalRequest>;
  /** Subagents still working; ended ones are in SQL (`EventStore.readSubagents`). */
  readonly subagents: ReadonlyMap<SubagentId, Subagent>;
  /** Its Comments (ADR 0113, `comments.ts`); absent when it has none. */
  readonly comments?: ReadonlyMap<CommentId, Comment>;
  /** Its Asides (ADR 0125, `asides.ts`), oldest first; absent when it has none. */
  readonly asides?: ReadonlyArray<Aside>;
  /** Its queued Turns in arrival order (`queuedTurns.ts`); absent when it has none. */
  readonly queue?: ReadonlyArray<QueuedTurn>;
  /** Unseen (ADR 0140): when its latest Turn ended, until a Client marks it seen; absent when seen. */
  readonly unseenSince?: string | undefined;
}

export interface ReadModel {
  readonly constellations: ReadonlyMap<ConstellationId, ConstellationRecord>;
  /** Sequence of the last event folded in; 0 for an empty store. */
  readonly sequence: number;
  readonly sessionStartLimit?: number;
  readonly hostResources?: ResourcesModel;
  readonly workspaces: ReadonlyMap<WorkspaceId, Workspace>;
  readonly worktrees: ReadonlyMap<WorktreeId, Worktree>;
  /** Checkout generations, named by their last WorktreeRemoved sequence. */
  readonly worktreeGenerations?: ReadonlyMap<
    WorkspaceId,
    ReadonlyMap<
      WorktreeId,
      ReadonlyArray<{ readonly sequence: number; readonly removedAt: string }>
    >
  >;
  readonly sessions: ReadonlyMap<SessionId, SessionRecord>;
  /** Review Checkouts not yet removed. Risk Summaries and Verdicts are in SQL only (`review.ts`). */
  readonly reviewCheckouts: ReadonlyMap<ReviewCheckoutId, ReviewCheckout>;
  /** Each Workspace's Vulnerabilities and Sweeps (`vulnerabilities.ts`); absent when none has any. */
  readonly vulnerabilities?: VulnerabilityBooks;
  /** The Host's Schedules (ADR 0145, `schedules/fold.ts`); absent before the first. */
  readonly schedules?: ScheduleBook;
}

const NO_BOOKS: VulnerabilityBooks = new Map();

export const emptyModel: ReadModel = {
  sequence: 0,
  hostResources: emptyResources(),
  constellations: new Map(),
  workspaces: new Map(),
  worktrees: new Map(),
  sessions: new Map(),
  reviewCheckouts: new Map(),
};

/** Turns kept per session in memory; the Turn in flight is the latest, so always among them. */
export const RECENT_TURNS = 32;

export {
  constellationOnlyEventTypes,
  hostOmittedEventTypes,
  isHostStreamEvent,
  isSubagentEvent,
  reviewOnlyEventTypes,
  sessionOf,
  sessionOnlyEventTypes,
} from "./eventStreams.ts";

export { approvalCapability, eventCapability, gatingCapabilities } from "./eventCapability.ts";

// ── Helpers ─────────────────────────────────────────────────────────────────

export const lastTurn = (record: SessionRecord): Turn | undefined =>
  record.turns[record.turns.length - 1];

export const workingTurn = (record: SessionRecord): Turn | undefined =>
  record.turns.find((turn) => turn.status === "working");

export const checkpointLabel = (ref: string): "before" | "after" | null => {
  if (ref.endsWith("/before")) return "before";

  return ref.endsWith("/after") ? "after" : null;
};

const withMap = <K, V>(map: ReadonlyMap<K, V>, key: K, value: V | undefined): Map<K, V> => {
  const next = new Map(map);

  if (value === undefined) next.delete(key);
  else next.set(key, value);

  return next;
};

const upsertTurn = (turns: ReadonlyArray<Turn>, turn: Turn): ReadonlyArray<Turn> => {
  const at = turns.findIndex((t) => t.id === turn.id);

  if (at === -1) {
    // A Turn older than every one in memory was evicted already and is final.
    if (turns.length >= RECENT_TURNS && turn.index < turns[0]!.index) return turns;
    const next = [...turns, turn].sort((a, b) => a.index - b.index);

    return next.length > RECENT_TURNS ? next.slice(next.length - RECENT_TURNS) : next;
  }

  const next = [...turns];
  next[at] = turn;

  return next;
};

// ── Reducer ─────────────────────────────────────────────────────────────────

/** The model an event is folded into, and what its envelope says about it. */
interface Fold {
  readonly model: ReadModel;
  readonly sequence: number;
  readonly at: string;
  /** The event records a Client's command (it carries a command id). */
  readonly byClient: boolean;
}

type Reducer = (fold: Fold) => ReadModel;

/** What one event changes in a session's record; `session` patches its fields. */
interface RecordChange {
  readonly session?: SessionPatch;
  readonly titleLocked?: boolean;
  readonly limitResetSeat?: string | null;
  readonly turns?: ReadonlyArray<Turn>;
  readonly pending?: ReadonlyMap<RequestId, ApprovalRequest>;
  readonly subagents?: ReadonlyMap<SubagentId, Subagent>;
  readonly unseenSince?: string | undefined;
}

/** Apply `f`'s change to a session's record; every change also sets `updatedAt`. */
const updateSession = (
  fold: Fold,
  sessionId: SessionId,
  f: (record: SessionRecord) => RecordChange
): ReadModel => {
  const { model } = fold;
  const record = model.sessions.get(sessionId);

  if (record === undefined) return model;
  const change = f(record);

  const next: SessionRecord = {
    ...record,
    unseenSince: change.unseenSince ?? record.unseenSince,
    session: patchSession(record.session, { ...change.session, updatedAt: fold.at }),
    titleLocked: change.titleLocked ?? record.titleLocked,
    limitResetSeat:
      change.limitResetSeat === undefined ? (record.limitResetSeat ?? null) : change.limitResetSeat,
    turns: change.turns ?? record.turns,
    pending: change.pending ?? record.pending,
    subagents: change.subagents ?? record.subagents,
  };

  return { ...model, sessions: withMap(model.sessions, sessionId, next) };
};

const setWorkspace =
  (event: { readonly workspace: Workspace }): Reducer =>
  ({ model }) => ({
    ...model,
    workspaces: withMap(model.workspaces, event.workspace.id, event.workspace),
  });

const removeWorkspace =
  (event: { readonly workspaceId: WorkspaceId }): Reducer =>
  ({ model }) =>
    purgeWorkspace(model, event.workspaceId);

const createSession =
  (event: { readonly session: AgentSession }): Reducer =>
  ({ model }) => ({
    ...model,
    sessions: withMap(model.sessions, event.session.id, {
      // A session logged before Celestials gets the planet it would have been given.
      session:
        event.session.celestial == null
          ? patchSession(event.session, {
              celestial: pickCelestial(model.sessions.values(), event.session),
            })
          : event.session,
      titleLocked: false,
      turns: [],
      pending: new Map(),
      subagents: new Map(),
    }),
  });

const resourceProjection =
  (event: DomainEvent): Reducer =>
  ({ model, at }) => {
    const current = model.hostResources ?? emptyResources();

    const hostResources = foldResources(
      {
        resources: new Map(current.resources),
        leases: new Map(current.leases),
        waiting: new Map(current.waiting),
      },
      [{ event, occurredAt: at }]
    );

    return { ...model, hostResources };
  };

/** A logged `TurnEnded` without the commit keeps the one its `CheckpointRecorded` folded in. */
const checkpointCommit = (turn: Turn, known: Turn | undefined): string | null =>
  turn.checkpointAfterCommit ??
  (known !== undefined && known.checkpointAfter === turn.checkpointAfter
    ? known.checkpointAfterCommit
    : null);

/** A Turn's start or end; its user-Turn number and reply preview come from the fold, not the event. */
const recordTurn =
  (started: boolean) =>
  ({ turn, actor }: { readonly turn: Turn; readonly actor?: Actor | null }): Reducer =>
  (fold) =>
    updateSession(fold, turn.sessionId, (r) => {
      const known = r.turns.find((t) => t.id === turn.id);

      const opened =
        started && known === undefined
          ? userTurnAfter(r.session.currentUserTurn, {
              id: turn.id,
              startedAt: turn.startedAt,
              continued: continuesUserTurn(turn),
            })
          : null;

      const withAttempt = known === undefined ? turn : withTurnAttempt(turn, known.workerAttemptId);

      const kept = patchTurn(withAttempt, {
        userTurnNumber: known?.userTurnNumber ?? opened?.number ?? turn.userTurnNumber,
        replyPreview: watchTriggered(turn.trigger)
          ? null
          : (known?.replyPreview ?? turn.replyPreview),
        checkpointAfterCommit: checkpointCommit(turn, known),
        // Who sent it: the TurnStarted's Actor, kept through the Turn's later events.
        actor: known?.actor ?? actor ?? turn.actor,
      });

      // Idle compaction's Turn leaves the reply the user last read.
      const quiet = started || kept.idleCompaction === true;

      return {
        session: {
          // Turn indexes are dense from 0, so the count is one past the highest seen.
          turnCount: Math.max(r.session.turnCount, turn.index + 1),
          currentUserTurn: opened ?? r.session.currentUserTurn,
          lastReplyPreview: quiet ? r.session.lastReplyPreview : kept.replyPreview,
          // A Turn starting is the Harness taking up any reports it had waiting.
          backgroundReportsPending: started ? false : r.session.backgroundReportsPending,
          // A newer Turn makes the Suggested Reply stale (ADR 0106).
          suggestedReply: started && known === undefined ? null : r.session.suggestedReply,
        },
        turns: upsertTurn(r.turns, kept),
        unpreviewedReply: r.unpreviewedReply === turn.id ? turn.id : undefined,
        unseenSince: started ? undefined : unseenAfter(kept, fold.at),
      };
    });

/** The working Turn's own reply sets its preview; `updatedAt` stays, as the Host stream omits it. */
const recordReply =
  (event: Extract<DomainEvent, { readonly _tag: "TurnItemCompleted" }>): Reducer =>
  ({ model }) => {
    const text = replyText(event);
    const record = text === null ? undefined : model.sessions.get(event.sessionId);
    const turn = record?.turns.find((t) => t.id === event.turnId && t.status === "working");
    const preview = text === null || turn === undefined ? null : replyPreview(text);

    if (record === undefined || turn === undefined || watchTriggered(turn.trigger)) return model;

    if (preview === null) {
      if (record.unpreviewedReply === turn.id || turn.replyPreview != null || text?.trim() === "")
        return model;

      return {
        ...model,
        sessions: withMap(model.sessions, event.sessionId, {
          ...record,
          unpreviewedReply: turn.id,
        }),
      };
    }

    const turns = upsertTurn(record.turns, patchTurn(turn, { replyPreview: preview }));

    return { ...model, sessions: withMap(model.sessions, event.sessionId, { ...record, turns }) };
  };

/** Stop was asked of the Turn in flight: the first request's time stays until a Continue. */
const recordInterrupt =
  (event: Extract<DomainEvent, { readonly _tag: "InterruptRequested" }>): Reducer =>
  (fold) =>
    updateSession(fold, event.sessionId, (r) => {
      const turn = r.turns.find((t) => t.id === event.turnId);

      return turn === undefined || turn.status !== "working" || turn.interruptRequestedAt != null
        ? {}
        : {
            turns: upsertTurn(
              r.turns,
              patchTurn(turn, { interruptRequestedAt: event.requestedAt })
            ),
          };
    });

/** The Stop's grace ran out on a Harness that closing would not stop: the Turn keeps working. */
const recordUnconfirmed =
  (event: Extract<DomainEvent, { readonly _tag: "InterruptUnconfirmed" }>): Reducer =>
  (fold) =>
    updateSession(fold, event.sessionId, (r) => {
      const turn = r.turns.find((t) => t.id === event.turnId);

      return turn === undefined || turn.status !== "working"
        ? {}
        : { turns: upsertTurn(r.turns, patchTurn(turn, { interruptUnconfirmedAt: event.at })) };
    });

const recordCheckpoint =
  (event: {
    readonly sessionId: SessionId;
    readonly turnId: TurnId;
    readonly ref: string;
    readonly commit: string;
  }): Reducer =>
  (fold) => {
    const label = checkpointLabel(event.ref);

    if (label === null) return fold.model;

    return updateSession(fold, event.sessionId, (r) => {
      const turn = r.turns.find((t) => t.id === event.turnId);

      if (turn === undefined) return {};

      const updated = patchTurn(
        turn,
        label === "before"
          ? { checkpointBefore: event.ref }
          : { checkpointAfter: event.ref, checkpointAfterCommit: event.commit }
      );

      return { turns: upsertTurn(r.turns, updated) };
    });
  };

const resolveRequest =
  (event: { readonly sessionId: SessionId; readonly requestId: RequestId }): Reducer =>
  (fold) =>
    updateSession(fold, event.sessionId, (r) => ({
      pending: withMap(r.pending, event.requestId, undefined),
    }));

const setCheckout =
  ({ checkout }: { readonly checkout: ReviewCheckout }): Reducer =>
  ({ model }) => ({
    ...model,
    reviewCheckouts: withMap(model.reviewCheckouts, checkout.id, checkout),
  });

const keep: Reducer = ({ model }) => model;

const foldQueuedTurnEvent =
  (event: QueuedTurnEvent): Reducer =>
  ({ model, at }) =>
    foldQueuedTurn(model, event, at);

const foldVulnerabilityEvent =
  (event: VulnerabilityEvent): Reducer =>
  ({ model, at }) => {
    const before = model.vulnerabilities ?? NO_BOOKS;
    const vulnerabilities = foldVulnerabilities(before, event, at);

    return vulnerabilities === before ? model : { ...model, vulnerabilities };
  };

const foldAside =
  (event: AsideEvent): Reducer =>
  ({ model }) =>
    withAsideEvent(model, event);

const foldCommentEvent =
  (event: CommentEvent): Reducer =>
  ({ model, at }) =>
    foldComment(model, event, at);

const apply: (event: DomainEvent) => Reducer = DomainEvent.match<Reducer>({
  // Constellation projections are folded separately by their graph decider.
  ConstellationStarted: () => keep,
  ConstellationStateChanged: () => keep,
  LeadChanged: () => keep,
  LeadTargetChanged: () => keep,
  LeadHandoverRequested: () => keep,
  LeadHandoverCancelled: () => keep,
  AttemptInterrupted: () => keep,
  AttemptStale: () => keep,
  AttemptFresh: () => keep,
  WorkerInputDelivered: () => keep,
  TaskDeclared: () => keep,
  TaskEdited: () => keep,
  TaskCanceled: () => keep,
  TaskProposed: () => keep,
  ProposalAccepted: () => keep,
  ProposalDeclined: () => keep,
  AttemptStarted: () => keep,
  AttemptProgressed: () => keep,
  AttemptClaimed: () => keep,
  ClaimApproved: () => keep,
  ClaimHandedUp: () => keep,
  AttemptBlocked: () => keep,
  AttemptUnblocked: () => keep,
  AttemptNudged: () => keep,
  AttemptAccepted: () => keep,
  AttemptRejected: () => keep,
  AttemptSettled: () => keep,
  GatePromoted: () => keep,
  NotificationQueued: () => keep,
  LeadNotified: () => keep,
  OperatorMessageSent: () => keep,
  OperatorMessageHeld: () => keep,
  OperatorMessageRouted: () => keep,
  OperatorMessageResolved: () => keep,
  PeerMessage: () => keep,
  LogbookNoted: () => keep,
  InspectionStarted: () => keep,
  InspectionRecorded: () => keep,
  InspectionEnded: () => keep,
  NavigatorAttached: () => keep,
  NavigatorReleased: () => keep,
  NavigatorWatched: () => keep,
  LeadProseChecked: () => keep,
  QuestionEscalated: () => keep,
  AttemptRecoveryContinued: () => keep,
  LoopChecked: () => keep,
  LoopCheckStarted: () => keep,
  LoopCheckSpawned: () => keep,
  LoopCheckSettled: () => keep,
  LoopRoundStarted: () => keep,
  LoopExited: () => keep,
  LoopStopped: () => keep,
  LoopCapRaised: () => keep,
  LoopTightened: () => keep,
  LoopRecheckRequested: () => keep,
  LoopEnded: () => keep,
  LoopHandedUp: () => keep,
  ResourceDeclared: resourceProjection,
  ResourceRemoved: resourceProjection,
  ResourceLeaseCanceled: resourceProjection,
  ResourceLeaseQueued: resourceProjection,
  ResourceLeased: resourceProjection,
  ResourceReleased: resourceProjection,

  WorkspaceRegistered: setWorkspace,
  WorkspaceUpdated: setWorkspace,
  WorkspaceRemoved: removeWorkspace,
  WorktreeDetected:
    ({ worktree }) =>
    ({ model }) => ({ ...model, worktrees: withMap(model.worktrees, worktree.id, worktree) }),
  WorktreeRemoved:
    ({ workspaceId, worktreeId }) =>
    ({ model, sequence, at }) => ({
      ...model,
      worktrees: withMap(model.worktrees, worktreeId, undefined),
      worktreeGenerations: withMap(
        model.worktreeGenerations ?? new Map(),
        workspaceId,
        withMap(model.worktreeGenerations?.get(workspaceId) ?? new Map(), worktreeId, [
          ...(model.worktreeGenerations?.get(workspaceId)?.get(worktreeId) ?? []),
          { sequence, removedAt: at },
        ])
      ),
    }),
  SessionCreated: (event) =>
    createSession({ session: createdSession(event.session, event.starter) }),
  SessionGrantRemembered: (event) => (fold) => {
    if (event.scope === "session")
      return updateSession(fold, event.sessionId, (r) => ({
        session: { grant: [...new Set([...r.session.grant, event.kind])] },
      }));
    const workspace = fold.model.workspaces.get(event.workspaceId);

    if (workspace === undefined) return fold.model;

    return {
      ...fold.model,
      workspaces: withMap(
        fold.model.workspaces,
        workspace.id,
        withWorkspace(workspace, {
          sessionGrant: [...new Set([...workspace.sessionGrant, event.kind])],
        })
      ),
    };
  },
  SessionStartLimitChanged: (event) => (fold) =>
    updateSession(fold, event.sessionId, () => ({ session: { startLimit: event.limit } })),
  // Data Source access is projected into data.sqlite (`data/approvalStore.ts`).
  DataAccessRevoked: () => (fold) => fold.model,
  HostSessionStartLimitChanged:
    (event) =>
    ({ model }) => ({ ...model, sessionStartLimit: event.limit }),
  SessionStateChanged: (event) => (fold) =>
    updateSession(fold, event.sessionId, (r) => ({
      session: {
        state: event.state,
        lastError: event.state === "failed" ? event.reason : r.session.lastError,
        limitResetsAt: event.state === "limited" ? (event.resetsAt ?? null) : null,
        fiveHourLimitAt: event.state === "limited" ? event.fiveHourLimitAt : undefined,
      },
      limitResetSeat: event.state === "limited" ? (event.resetSeat ?? null) : null,
    })),
  SessionRenamed: (event) => (fold) =>
    updateSession(fold, event.sessionId, (r) => ({
      // A rename a Client asked for (it carries a command id) locks the title.
      titleLocked: r.titleLocked || fold.byClient,
      session: { title: event.title },
    })),
  SessionPinned: (event) => (fold) =>
    updateSession(fold, event.sessionId, () => ({ session: { pinnedAt: event.pinnedAt } })),
  SessionSeenChanged: (event) => (fold) => markSeen(fold.model, event.sessionId, event.unseenSince),
  SessionResumeAtResetChanged: (event) => (fold) =>
    updateSession(fold, event.sessionId, () => ({
      session: { resumeAtReset: event.resumeAtReset },
    })),
  SessionCursorUpdated: (event) => (fold) =>
    updateSession(fold, event.sessionId, () => ({
      session: { harnessCursor: event.harnessCursor },
    })),
  SessionPermissionModeChanged: (event) => (fold) =>
    updateSession(fold, event.sessionId, () => ({
      session: { permissionMode: event.permissionMode },
    })),
  SessionModelChanged: (event) => (fold) =>
    updateSession(fold, event.sessionId, (record) => ({
      session: changedModel(record.session, event),
    })),
  SessionSetupChanged: (event) => (fold) =>
    updateSession(fold, event.sessionId, () => ({ session: { worktreeSetup: event.setup } })),
  SessionContextUsed: (event) => (fold) =>
    updateSession(fold, event.sessionId, () => ({ session: { contextUsage: event.usage } })),
  SessionChildStopChanged: (event) => (fold) =>
    updateSession(fold, event.sessionId, ({ session }) => ({
      session: childStopPatch(session, event.pending),
    })),
  SessionBackgroundTasksChanged: (event) => (fold) =>
    updateSession(fold, event.sessionId, () => ({
      session: {
        backgroundTasks: event.tasks,
        backgroundChangedAt: fold.at,
        backgroundReportsPending: event.reportsPending,
      },
    })),
  SessionCompacted: (event) => (fold) =>
    updateSession(fold, event.sessionId, () => ({ session: { lastCompaction: event.compaction } })),
  SessionReplySuggested: (event) => (fold) =>
    updateSession(fold, event.sessionId, (r) =>
      // Only for the latest Turn: one that arrives after a newer Turn started is already stale.
      lastTurn(r)?.id === event.reply.turnId ? { session: { suggestedReply: event.reply } } : {}
    ),
  AsideAsked: foldAside,
  AsideAnswered: foldAside,
  AsideFailed: foldAside,
  AsideStopped: foldAside,
  AsideCleared: foldAside,
  /** Only Clients act on these; the read model keeps nothing. */
  SessionBackgroundCommandFailed:
    () =>
    ({ model }) =>
      model,
  SessionNotified:
    () =>
    ({ model }) =>
      model,
  TurnStarted: (event) => (fold) =>
    leftQueue(
      carriedBy(recordTurn(true)(event)(fold), event.turn),
      event.turn.sessionId,
      event.turn.id
    ),
  TurnEnded: recordTurn(false),
  InterruptRequested: recordInterrupt,
  InterruptUnconfirmed: recordUnconfirmed,
  TurnItemCompleted: recordReply,
  CheckpointRecorded: recordCheckpoint,
  ApprovalRequested:
    ({ request }) =>
    (fold) =>
      updateSession(fold, request.sessionId, (r) => ({
        pending: withMap(r.pending, request.id, request),
      })),
  ApprovalResolved: resolveRequest,
  ApprovalWithdrawn: resolveRequest,
  SubagentStarted:
    ({ subagent }) =>
    (fold) =>
      updateSession(fold, subagent.sessionId, (r) => ({
        subagents: withMap(r.subagents, subagent.id, subagent),
      })),
  SubagentEnded:
    ({ subagent }) =>
    (fold) =>
      updateSession(fold, subagent.sessionId, (r) => ({
        subagents: withMap(r.subagents, subagent.id, undefined),
      })),
  TurnsAccepted: (event) => (fold) =>
    updateSession(fold, event.sessionId, (r) => ({
      session: {
        acceptedThroughIndex: event.throughIndex,
        acceptedThroughUserTurn:
          event.throughUserTurn ??
          r.turns.find((t) => t.id === event.throughTurnId)?.userTurnNumber ??
          null,
      },
    })),
  TurnsReverted: (event) => (fold) => updateSession(fold, event.sessionId, () => ({})),
  SessionPullRequestLinked: (event) => (fold) =>
    updateSession(fold, event.sessionId, () => ({ session: { pullRequest: event.pullRequest } })),
  ReviewCheckoutOpened: setCheckout,
  ReviewCheckoutChanged: setCheckout,
  ReviewCheckoutRemoved:
    ({ checkoutId }) =>
    ({ model }) => ({
      ...model,
      reviewCheckouts: withMap(model.reviewCheckouts, checkoutId, undefined),
    }),
  // Review-only events change SQL (`review.ts`), not the read model.
  RiskSummaryStarted: () => keep,
  RiskSummaryLayerChanged: () => keep,
  RiskFindingsRecorded: () => keep,
  RiskFindingLinked: () => keep,
  RiskFindingResolved: () => keep,
  RiskSummaryEnded: () => keep,
  VerdictRecorded: () => keep,
  CommentAdded: foldCommentEvent,
  CommentEdited: foldCommentEvent,
  CommentResolved: foldCommentEvent,
  CommentReopened: foldCommentEvent,
  CommentOutdated: foldCommentEvent,
  TurnQueued: foldQueuedTurnEvent,
  QueuedTurnEdited: foldQueuedTurnEvent,
  QueuedTurnCancelled: foldQueuedTurnEvent,
  SweepStarted: foldVulnerabilityEvent,
  SweepFinished: foldVulnerabilityEvent,
  VulnerabilityRecorded: foldVulnerabilityEvent,
  VulnerabilityFound: foldVulnerabilityEvent,
  VulnerabilityUpdated: foldVulnerabilityEvent,
  VulnerabilityDismissalProposed: foldVulnerabilityEvent,
  VulnerabilityDismissed: foldVulnerabilityEvent,
  VulnerabilityReopened: foldVulnerabilityEvent,
  VulnerabilityFixed: foldVulnerabilityEvent,
  VulnerabilitiesMerged: foldVulnerabilityEvent,
  ...eachScheduleEvent(scheduleReducer),
});

type WatchTurnEvent = Extract<DomainEvent, { _tag: "TurnEnded" | "TurnStarted" }>;

export const foldLeadTurn = (
  model: ReadModel,
  event: WatchTurnEvent,
  sequence: number
): ReadModel => {
  const { turn } = event;
  let constellations: Map<ConstellationId, ConstellationRecord> | undefined;

  for (const [id, record] of model.constellations) {
    if (
      record.graph.leadSessionId !== turn.sessionId ||
      record.graph.navigatorSessionId == null ||
      record.watch === null
    )
      continue;

    const watch = DomainEvent.guards.TurnEnded(event)
      ? foldEndedLeadTurn(record.watch, event, sequence)
      : foldReopenedLeadTurn(record.watch, turn.id);

    if (watch !== record.watch)
      (constellations ??= new Map(model.constellations)).set(id, { ...record, watch });
  }

  return constellations === undefined ? model : { ...model, constellations };
};

/** What a Session event changes in the Navigators' watches. */
const foldWatched = (model: ReadModel, { event, sequence }: EventEnvelope): ReadModel => {
  if (DomainEvent.guards.TurnEnded(event) || DomainEvent.guards.TurnStarted(event))
    return foldLeadTurn(model, event, sequence);

  return DomainEvent.guards.ApprovalResolved(event) ||
    DomainEvent.guards.ApprovalWithdrawn(event) ||
    (DomainEvent.guards.ApprovalRequested(event) && event.request.forUser === true)
    ? foldHarnessQuestions(model)
    : model;
};

export const project = (model: ReadModel, envelope: EventEnvelope): ReadModel => {
  const graph = graphEvent(envelope.event);

  if (graph !== null) {
    const folded = foldConstellation(
      model.constellations.get(graph.constellationId),
      graph,
      envelope.occurredAt
    );

    return {
      ...model,
      sequence: envelope.sequence,
      constellations:
        folded === undefined
          ? model.constellations
          : new Map([...model.constellations, [graph.constellationId, folded]]),
    };
  }

  const next = apply(envelope.event)({
    model,
    at: envelope.occurredAt,
    sequence: envelope.sequence,
    byClient: envelope.commandId !== null,
  });

  return { ...foldWatched(next, envelope), sequence: envelope.sequence };
};

/**
 * Fold events into one session's record exactly as `project` would, without
 * the rest of the model. The session lifecycle machine (`engine/session.ts`)
 * updates its context with it, so its snapshot is always the one the log folds to.
 */
export const foldSession = (
  sessionId: SessionId,
  record: SessionRecord | undefined,
  events: ReadonlyArray<DomainEvent>,
  occurredAt: string
): SessionRecord | undefined => {
  let model: ReadModel = {
    ...emptyModel,
    sessions: record === undefined ? new Map() : new Map([[sessionId, record]]),
  };

  for (const event of events)
    model = apply(event)({ model, at: occurredAt, byClient: false, sequence: 0 });

  return model.sessions.get(sessionId);
};
