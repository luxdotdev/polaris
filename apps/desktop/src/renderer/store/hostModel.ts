/**
 * One Host's read model in the renderer: its Workspaces, Worktrees and Agent
 * Sessions (with pending approvals), folded from the host feed exactly as the
 * Daemon folds its log (`apps/daemon/src/store/model.ts`). A Snapshot resets it.
 */
import {
  type ConstellationListings,
  constellationListings,
  foldConstellationListings,
  continuesUserTurn,
  isAttachedNavigator,
  navigatedLeads,
  orderWorkspaces,
  turnNotifies,
  watchTriggered,
} from "@polaris/protocol";
import type {
  Capability,
  CurrentUserTurn,
  HostResource,
  ResourceEvent,
  ResourceLease,
  Sequence,
  ApprovalDecision,
  ApprovalRequest,
  Subagent,
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  ReviewCheckout,
  SessionNotification,
  Turn,
  TurnId,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import type { UserTurn } from "../../shared/needsYou.ts";
import { Match, Predicate } from "effect";
import { applyResourceEvent, type HostResources, resourcesFromSnapshot } from "./hostResources.ts";
import {
  applyScheduleEvent,
  type HostSchedules,
  SCHEDULE_ALERTS_KEPT,
  type ScheduleAlert,
  scheduleAlertOf,
  type ScheduleData,
  type ScheduleEvent,
  schedulesFromSnapshot,
} from "./hostSchedules.ts";
import type { SessionData } from "./plain.ts";

/** An approval a Client answered: who, when, and what it was (for "Answered on <device>"). */
export interface ResolvedApproval {
  readonly request: ApprovalRequest;
  /** The device label of the Client that answered first (`ApprovalResolved.resolvedBy`). */
  readonly resolvedBy: string;
  /** The Teammate who answered, by name, in a shared session (ENG-941); null for the owner's. */
  readonly teammate?: string | null;
  readonly decision: ApprovalDecision["_tag"];
  readonly at: string;
}

/** How many resolutions a session keeps. */
const RESOLVED_KEPT = 3;

/** `SessionBackgroundCommandFailed`: the command named (null: every one) and the Harness's reason. */
/** A queued Turn the Host would not start, with why ("Their share ended"). */
export interface QueueDrop {
  readonly turnId: string;
  readonly reason: string;
}

export interface BackgroundFailure {
  readonly itemId: string | null;
  readonly reason: string;
}

export interface SessionEntry {
  readonly session: SessionData;
  readonly pendingApprovals: ReadonlyArray<ApprovalRequest>;
  readonly quietLead?: boolean;
  /** The most recent Turn ended without a generic banner (ADR 0124). */
  readonly quietTurnEnd?: boolean;
  /** The latest resolutions this Client saw live, newest last; not in snapshots. */
  readonly resolved?: ReadonlyArray<ResolvedApproval>;
  readonly lastTurnPreview: string | null;
  /** The latest Turn's id; null until one is seen live on an older Daemon, whose snapshots lack it. */
  readonly lastTurnId?: TurnId | null;
  /** The latest Turn the Harness didn't start itself, seen live; snapshots don't carry it. */
  readonly userTurn?: UserTurn | undefined;
  /** The latest Turn, seen live, is a Navigator's Watch Turn (ADR 0124); snapshots don't carry it. */
  readonly watchTurn?: boolean;
  /** The latest notification an agent sent from this session (`notify`), seen live. */
  readonly lastNotification?: SessionNotification;
  /** The latest Run in background the Harness couldn't carry out, seen live; a new object each time. */
  readonly lastBackgroundFailure?: BackgroundFailure;
  /** The latest queued Turn the Host cancelled itself, seen live; a new object each time. */
  readonly lastQueueDrop?: QueueDrop;
  /** Subagents still working in this session. */
  readonly subagents: ReadonlyArray<Subagent>;
  /** Unseen (ADR 0140): when its latest Turn ended, null once seen on any Client. */
  readonly unseenSince?: string | null;
}

export interface HostModel {
  readonly sequence: Sequence;
  /** False until the feed says everything up to now has arrived (or while painted from cache). */
  readonly synchronized: boolean;
  /** Painted from the last cached snapshot; replaced by the first live Snapshot. */
  readonly fromCache: boolean;
  readonly workspaces: ReadonlyMap<string, Workspace>;
  readonly worktrees: ReadonlyMap<string, Worktree>;
  readonly sessions: ReadonlyMap<string, SessionEntry>;
  readonly listings: ConstellationListings;
  /** Review Checkouts on this Host, by id. */
  readonly reviewCheckouts: ReadonlyMap<string, ReviewCheckout>;
  /** Resources, leases and the queue on this Host (C1-R). */
  readonly resources: HostResources;
  /** The Schedules this Client may see (ADR 0145), by id. */
  readonly schedules: HostSchedules;
  /** Schedule trouble from events folded live, newest last; a Snapshot adds none. */
  readonly scheduleAlerts: ReadonlyArray<ScheduleAlert>;
}

export const emptyHostModel: HostModel = {
  // SAFETY: sequences start at 1, so 0 precedes every real one.
  sequence: 0 as Sequence,
  synchronized: false,
  fromCache: false,
  workspaces: new Map(),
  worktrees: new Map(),
  sessions: new Map(),
  listings: constellationListings(),
  reviewCheckouts: new Map(),
  resources: resourcesFromSnapshot(),
  schedules: schedulesFromSnapshot(),
  scheduleAlerts: [],
};

const withEntry = <V>(map: ReadonlyMap<string, V>, key: string, value: V | undefined) => {
  const next = new Map(map);

  if (value === undefined) next.delete(key);
  else next.set(key, value);

  return next;
};

const entryOf = (summary: SessionEntry & { readonly latestTurnId?: TurnId }): SessionEntry => ({
  session: summary.session,
  pendingApprovals: summary.pendingApprovals,
  quietLead: summary.quietLead ?? false,
  lastTurnPreview: summary.lastTurnPreview,
  subagents: summary.subagents,
  lastTurnId: summary.latestTurnId ?? null,
  unseenSince: summary.unseenSince ?? null,
});

type SessionChange = (entry: SessionEntry) => SessionEntry;

interface SessionUpdate {
  readonly model: HostModel;
  readonly sessionId: string;
  readonly at: string;
  readonly change: SessionChange;
}

/** Applies `change` to a session's entry and stamps `updatedAt`; unknown sessions are ignored. */
const updateSession = ({ model, sessionId, at, change }: SessionUpdate): HostModel => {
  const entry = model.sessions.get(sessionId);

  if (entry === undefined) return model;
  const next = change(entry);

  return {
    ...model,
    sessions: withEntry(model.sessions, sessionId, {
      ...next,
      session: { ...next.session, updatedAt: at },
    }),
  };
};

const patch =
  (fields: Partial<SessionData>): SessionChange =>
  (entry) => ({ ...entry, session: { ...entry.session, ...fields } });

const withoutRequest =
  (sessionId: string, requestId: string): SessionChange =>
  (entry) => ({
    ...entry,
    pendingApprovals: entry.pendingApprovals.filter(
      (r) => r.id !== requestId || r.sessionId !== sessionId
    ),
  });

type Fold = (model: HostModel, at: string) => HostModel;

const onSession =
  (sessionId: string, change: SessionChange): Fold =>
  (model, at) =>
    updateSession({ model, sessionId, at, change });

type TurnFacts = Pick<Turn, "id" | "sessionId" | "index" | "prompt" | "startedAt"> &
  Partial<Pick<Turn, "trigger" | "userTurnNumber" | "replyPreview" | "idleCompaction" | "status">>;

/** A numbered opener moves the user Turn forward; a continuation keeps its opener. */
const currentUserTurn = (session: SessionData, turn: TurnFacts): CurrentUserTurn | null => {
  const number = turn.userTurnNumber ?? null;
  const current = session.currentUserTurn ?? null;

  if (current !== null && continuesUserTurn(turn)) return current;

  return number !== null && number > (current?.number ?? 0)
    ? { turnId: turn.id, number, startedAt: turn.startedAt }
    : current;
};

/** The Suggested Reply stays only for the Turn it follows; a newer Turn makes it stale. */
const replyAfter = (session: SessionData, turnId: string) =>
  session.suggestedReply?.turnId === turnId ? session.suggestedReply : null;

/** Idle compaction's Turn moves nothing the user reads: the last prompt and reply stay. */
const onCompactionTurn = (turn: TurnFacts) =>
  onSession(turn.sessionId, (entry) => ({
    ...entry,
    lastTurnId: turn.id,
    watchTurn: false,
    quietTurnEnd: false,
    session: {
      ...entry.session,
      turnCount: Math.max(entry.session.turnCount, turn.index + 1),
      suggestedReply: replyAfter(entry.session, turn.id),
    },
  }));

/** The user's own prompt; a Turn Polaris or the Harness started (any trigger) keeps the last one. */
const promptPreview = <K extends string | null>(turn: TurnFacts, kept: K): string | K =>
  turn.trigger == null ? turn.prompt.slice(0, 140) : kept;

const onUserOrHarnessTurn = (turn: TurnFacts, ended: boolean, quietNavigator: boolean) =>
  onSession(turn.sessionId, (entry) => ({
    ...entry,
    lastTurnPreview: promptPreview(turn, entry.lastTurnPreview),
    lastTurnId: turn.id,
    watchTurn: watchTriggered(turn.trigger),
    quietTurnEnd:
      ended &&
      (quietNavigator || !turnNotifies(entry.quietLead === true, watchTriggered(turn.trigger))),
    userTurn:
      turn.index === 0 || !continuesUserTurn(turn)
        ? {
            id: turn.id,
            startedAt: turn.startedAt,
            prompt: promptPreview(turn, entry.userTurn?.prompt ?? ""),
          }
        : entry.userTurn,
    session: {
      ...entry.session,
      turnCount: Math.max(entry.session.turnCount, turn.index + 1),
      currentUserTurn: currentUserTurn(entry.session, turn),
      suggestedReply: replyAfter(entry.session, turn.id),
      lastReplyPreview: ended
        ? (turn.replyPreview ?? null)
        : (entry.session.lastReplyPreview ?? null),
      // A Turn starting is the Harness taking up any reports it had waiting.
      backgroundReportsPending: ended ? entry.session.backgroundReportsPending : false,
    },
  }));

const onTurn =
  (turn: TurnFacts, ended: boolean): Fold =>
  (model, at) => {
    if (turn.idleCompaction === true) return onCompactionTurn(turn)(model, at);

    const quietNavigator =
      ended && turn.status === "completed" && isAttachedNavigator(model.listings, turn.sessionId);

    return onUserOrHarnessTurn(turn, ended, quietNavigator)(model, at);
  };

/** Seen or Unseen alone, as the Daemon folds it: `updatedAt` stays, so no list reorders. */
const withUnseen =
  (sessionId: string, unseenSince: string | null): Fold =>
  (model) => {
    const entry = model.sessions.get(sessionId);

    if (entry === undefined) return model;

    return { ...model, sessions: withEntry(model.sessions, sessionId, { ...entry, unseenSince }) };
  };

/**
 * A Turn ending leaves its session Unseen since it ended (the Daemon's `unseenAfter`), on a Host
 * that announced `session.unseen`: an older one could never clear it.
 */
const onTurnEnded =
  (turn: TurnFacts & Pick<Turn, "endedAt">, tracksUnseen: boolean): Fold =>
  (model, at) => {
    const next = onTurn(turn, true)(model, at);

    return turn.idleCompaction === true || !tracksUnseen
      ? next
      : withUnseen(turn.sessionId, turn.endedAt ?? at)(next, at);
  };

const removeWorkspace =
  (workspaceId: string): Fold =>
  (model) => ({
    ...model,
    workspaces: withEntry(model.workspaces, workspaceId, undefined),
    worktrees: new Map([...model.worktrees].filter(([, wt]) => wt.workspaceId !== workspaceId)),
    // Removal purges its sessions, archived ones included (docs/adr/0086).
    sessions: new Map(
      [...model.sessions].filter(([, entry]) => entry.session.workspaceId !== workspaceId)
    ),
  });

const unchanged: Fold = (model) => model;

const onResources =
  (event: ResourceEvent): Fold =>
  (model, at) => ({
    ...model,
    resources: applyResourceEvent(model.resources, event, at),
  });

/** Only an event folded after `Synchronized` alerts: catching up and Snapshots stay quiet. */
const alertsAfter = (model: HostModel, event: ScheduleEvent, at: string) => {
  const alert = model.synchronized ? scheduleAlertOf(model.schedules, event, at) : null;

  return alert === null
    ? model.scheduleAlerts
    : [...model.scheduleAlerts, alert].slice(-SCHEDULE_ALERTS_KEPT);
};

const onSchedules =
  (event: ScheduleEvent): Fold =>
  (model, at) => ({
    ...model,
    schedules: applyScheduleEvent(model.schedules, event, at),
    scheduleAlerts: alertsAfter(model, event, at),
  });

const withCheckout =
  (checkoutId: string, checkout: ReviewCheckout | undefined): Fold =>
  (model) => ({
    ...model,
    reviewCheckouts: withEntry(model.reviewCheckouts, checkoutId, checkout),
  });

const fold = (event: DomainEvent, tracksUnseen: boolean, approvalSessionId?: string): Fold =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      // Constellation events are projected in their own view.
      ConstellationStarted: () => unchanged,
      ConstellationStateChanged: () => unchanged,
      LeadChanged: () => unchanged,
      LeadTargetChanged: () => unchanged,
      LeadHandoverRequested: () => unchanged,
      LeadHandoverCancelled: () => unchanged,
      AttemptInterrupted: () => unchanged,
      AttemptStale: () => unchanged,
      AttemptFresh: () => unchanged,
      WorkerInputDelivered: () => unchanged,
      TaskDeclared: () => unchanged,
      TaskEdited: () => unchanged,
      TaskCanceled: () => unchanged,
      TaskProposed: () => unchanged,
      ProposalAccepted: () => unchanged,
      ProposalDeclined: () => unchanged,
      AttemptStarted: () => unchanged,
      AttemptProgressed: () => unchanged,
      ClaimApproved: () => unchanged,
      ClaimHandedUp: () => unchanged,
      AttemptBlocked: () => unchanged,
      AttemptUnblocked: () => unchanged,
      AttemptNudged: () => unchanged,
      AttemptClaimed: () => unchanged,
      AttemptAccepted: () => unchanged,
      AttemptRejected: () => unchanged,
      AttemptSettled: () => unchanged,
      GatePromoted: () => unchanged,
      NotificationQueued: () => unchanged,
      LeadNotified: () => unchanged,
      OperatorMessageSent: () => unchanged,
      OperatorMessageHeld: () => unchanged,
      OperatorMessageRouted: () => unchanged,
      OperatorMessageResolved: () => unchanged,
      PeerMessage: () => unchanged,
      LogbookNoted: () => unchanged,
      InspectionStarted: () => unchanged,
      InspectionRecorded: () => unchanged,
      InspectionEnded: () => unchanged,
      NavigatorAttached: () => unchanged,
      NavigatorReleased: () => unchanged,
      NavigatorWatched: () => unchanged,
      LeadProseChecked: () => unchanged,
      QuestionEscalated: () => unchanged,
      AttemptRecoveryContinued: () => unchanged,
      LoopChecked: () => unchanged,
      LoopCheckStarted: () => unchanged,
      LoopCheckSpawned: () => unchanged,
      LoopCheckSettled: () => unchanged,
      LoopRoundStarted: () => unchanged,
      LoopExited: () => unchanged,
      LoopStopped: () => unchanged,
      LoopCapRaised: () => unchanged,
      LoopTightened: () => unchanged,
      LoopRecheckRequested: () => unchanged,
      LoopEnded: () => unchanged,
      LoopHandedUp: () => unchanged,
      ResourceDeclared: onResources,
      ResourceRemoved: onResources,
      ResourceLeaseCanceled: onResources,
      ResourceLeaseQueued: onResources,
      ResourceLeased: onResources,
      ResourceReleased: onResources,

      WorkspaceRegistered:
        ({ workspace }): Fold =>
        (m) => ({
          ...m,
          workspaces: withEntry(m.workspaces, workspace.id, workspace),
        }),
      WorkspaceUpdated:
        ({ workspace }): Fold =>
        (m) => ({
          ...m,
          workspaces: withEntry(m.workspaces, workspace.id, workspace),
        }),
      WorkspaceRemoved: ({ workspaceId }) => removeWorkspace(workspaceId),
      WorktreeDetected:
        ({ worktree }): Fold =>
        (m) => ({
          ...m,
          worktrees: withEntry(m.worktrees, worktree.id, worktree),
        }),
      WorktreeRemoved:
        ({ worktreeId }): Fold =>
        (m) => ({
          ...m,
          worktrees: withEntry(m.worktrees, worktreeId, undefined),
        }),
      HostSessionStartLimitChanged: () => unchanged,
      SessionGrantRemembered: ({ sessionId, kind, scope }) =>
        scope === "session"
          ? onSession(sessionId, (entry) =>
              patch({ grant: [...new Set([...entry.session.grant, kind])] })(entry)
            )
          : unchanged,
      SessionStartLimitChanged: ({ sessionId, limit }) =>
        onSession(sessionId, patch({ startLimit: limit })),
      SessionCreated:
        ({ session }): Fold =>
        (m) => ({
          ...m,
          sessions: withEntry(m.sessions, session.id, {
            session,
            pendingApprovals: [],
            lastTurnPreview: null,
            subagents: [],
          }),
        }),
      SessionStateChanged: ({ sessionId, state, reason, resetsAt }) =>
        onSession(sessionId, (entry) =>
          patch({
            state,
            lastError: state === "failed" ? reason : entry.session.lastError,
            limitResetsAt: state === "limited" ? (resetsAt ?? null) : null,
          })(entry)
        ),
      SessionRenamed: ({ sessionId, title }) => onSession(sessionId, patch({ title })),
      SessionPinned: ({ sessionId, pinnedAt }) => onSession(sessionId, patch({ pinnedAt })),
      SessionSeenChanged: ({ sessionId, unseenSince }) => withUnseen(sessionId, unseenSince),
      SessionResumeAtResetChanged: ({ sessionId, resumeAtReset }) =>
        onSession(sessionId, patch({ resumeAtReset })),
      SessionCursorUpdated: ({ sessionId, harnessCursor }) =>
        onSession(sessionId, patch({ harnessCursor })),
      SessionModelChanged: ({ sessionId, model, effort, serviceTier, daybreak }) =>
        onSession(sessionId, (entry) =>
          patch({
            model,
            effort,
            serviceTier: serviceTier ?? entry.session.serviceTier,
            daybreak: daybreak ?? entry.session.daybreak,
          })(entry)
        ),
      SessionPermissionModeChanged: ({ sessionId, permissionMode }) =>
        onSession(sessionId, patch({ permissionMode })),
      SessionSetupChanged: ({ sessionId, setup }) =>
        onSession(sessionId, patch({ worktreeSetup: setup })),
      SessionContextUsed: ({ sessionId, usage }) =>
        onSession(sessionId, patch({ contextUsage: usage })),
      // Child Stops belong to the child session stream, not its parent's Host row.
      SessionChildStopChanged: () => unchanged,
      SessionBackgroundTasksChanged: ({ sessionId, tasks, reportsPending }) =>
        onSession(
          sessionId,
          patch({ backgroundTasks: tasks, backgroundReportsPending: reportsPending })
        ),
      SessionCompacted: ({ sessionId, compaction }) =>
        onSession(sessionId, patch({ lastCompaction: compaction })),
      // A reply for a Turn older than the latest is already stale.
      SessionReplySuggested: ({ sessionId, reply }) =>
        onSession(sessionId, (entry) =>
          (entry.lastTurnId ?? reply.turnId) === reply.turnId
            ? patch({ suggestedReply: reply })(entry)
            : entry
        ),
      SessionNotified: ({ sessionId, notification }) =>
        onSession(sessionId, (entry) => ({ ...entry, lastNotification: notification })),
      SessionBackgroundCommandFailed: ({ sessionId, itemId, reason }) =>
        onSession(sessionId, (entry) => ({
          ...entry,
          lastBackgroundFailure: { itemId, reason },
        })),
      TurnStarted: ({ turn }) => onTurn(turn, false),
      TurnEnded: ({ turn }) => onTurnEnded(turn, tracksUnseen),
      InterruptRequested: () => unchanged,
      InterruptUnconfirmed: () => unchanged,
      TurnItemCompleted: () => unchanged,
      SubagentStarted: ({ subagent }) =>
        onSession(subagent.sessionId, (entry) => ({
          ...entry,
          subagents: [...entry.subagents.filter((r) => r.id !== subagent.id), subagent],
        })),
      SubagentEnded: ({ subagent }) =>
        onSession(subagent.sessionId, (entry) => ({
          ...entry,
          subagents: entry.subagents.filter((r) => r.id !== subagent.id),
        })),
      CheckpointRecorded: () => unchanged,
      TurnsAccepted: ({ sessionId, throughIndex, throughUserTurn }) =>
        onSession(
          sessionId,
          patch({ acceptedThroughIndex: throughIndex, acceptedThroughUserTurn: throughUserTurn })
        ),
      TurnsReverted: () => unchanged,
      SessionPullRequestLinked: ({ sessionId, pullRequest }) =>
        onSession(sessionId, patch({ pullRequest })),
      ReviewCheckoutOpened: ({ checkout }) => withCheckout(checkout.id, checkout),
      ReviewCheckoutChanged: ({ checkout }) => withCheckout(checkout.id, checkout),
      ReviewCheckoutRemoved: ({ checkoutId }) => withCheckout(checkoutId, undefined),
      // Risk Summaries and Verdicts are review-only: the Review UI keeps its own (M2-F).
      RiskSummaryStarted: () => unchanged,
      RiskSummaryLayerChanged: () => unchanged,
      RiskFindingsRecorded: () => unchanged,
      RiskFindingLinked: () => unchanged,
      RiskFindingResolved: () => unchanged,
      RiskSummaryEnded: () => unchanged,
      VerdictRecorded: () => unchanged,
      // Vulnerability events never reach the Host stream; `vulnerabilities.watch` serves them.
      SweepStarted: () => unchanged,
      SweepFinished: () => unchanged,
      VulnerabilityRecorded: () => unchanged,
      VulnerabilityFound: () => unchanged,
      VulnerabilityUpdated: () => unchanged,
      VulnerabilityDismissalProposed: () => unchanged,
      VulnerabilityDismissed: () => unchanged,
      VulnerabilityReopened: () => unchanged,
      VulnerabilityFixed: () => unchanged,
      VulnerabilitiesMerged: () => unchanged,
      // A Daemon keeps this one to itself.
      DataAccessRevoked: () => unchanged,
      ScheduleCreated: onSchedules,
      ScheduleChanged: onSchedules,
      SchedulePaused: onSchedules,
      ScheduleResumed: onSchedules,
      ScheduleCancelled: onSchedules,
      ScheduleHandedOff: onSchedules,
      ScheduleFired: onSchedules,
      ScheduleSkipped: onSchedules,
      ScheduleFailed: onSchedules,
      // Comments (ADR 0113) are folded once the Desktop App announces `session.comments`.
      // Asides reach only the session's feed, not the Host stream.
      AsideAsked: () => unchanged,
      AsideAnswered: () => unchanged,
      AsideFailed: () => unchanged,
      AsideStopped: () => unchanged,
      AsideCleared: () => unchanged,
      CommentAdded: () => unchanged,
      CommentEdited: () => unchanged,
      CommentResolved: () => unchanged,
      CommentReopened: () => unchanged,
      CommentOutdated: () => unchanged,
      // The queue itself is folded per session (`sessionQueue.ts`); here only the Host's drops.
      TurnQueued: () => unchanged,
      QueuedTurnEdited: () => unchanged,
      QueuedTurnCancelled: ({ sessionId, turnId, actor, reason }) =>
        actor === null && reason !== null
          ? onSession(sessionId, (entry) => ({ ...entry, lastQueueDrop: { turnId, reason } }))
          : unchanged,
      ApprovalRequested: ({ request }) =>
        onSession(approvalSessionId ?? request.sessionId, (entry) => ({
          ...entry,
          pendingApprovals: [
            ...withoutRequest(request.sessionId, request.id)(entry).pendingApprovals,
            request,
          ],
        })),
      ApprovalResolved:
        ({ sessionId, requestId, resolvedBy, decision, actor }): Fold =>
        (m, at) =>
          updateSession({
            model: m,
            sessionId: approvalSessionId ?? sessionId,
            at,
            change: (entry) => {
              const request = entry.pendingApprovals.find(
                (r) => r.id === requestId && r.sessionId === sessionId
              );

              const next = withoutRequest(sessionId, requestId)(entry);

              if (request === undefined) return next;

              const teammate =
                actor != null && Predicate.isTagged(actor, "Teammate") ? actor.name : null;

              const resolution = { request, resolvedBy, teammate, decision: decision._tag, at };

              return {
                ...next,
                resolved: [...(entry.resolved ?? []), resolution].slice(-RESOLVED_KEPT),
              };
            },
          }),
      ApprovalWithdrawn: ({ sessionId, requestId }) =>
        onSession(approvalSessionId ?? sessionId, withoutRequest(sessionId, requestId)),
    })
  );

const applyListings = (model: HostModel, listings: ConstellationListings): HostModel => {
  const quiet = navigatedLeads(listings);
  const sessions = new Map(model.sessions);

  for (const [id, entry] of sessions) {
    const quietLead = quiet.has(id);

    if ((entry.quietLead ?? false) !== quietLead) sessions.set(id, { ...entry, quietLead });
  }

  return { ...model, listings, sessions };
};

/** What the Host announced; the fold leaves out what an older Daemon can't keep current. */
export type HostCapabilities = ReadonlyArray<Capability>;

export const applyEnvelope = (
  model: HostModel,
  envelope: EventEnvelope,
  capabilities: HostCapabilities = [],
  approvalSessionId?: string
): HostModel => {
  // Resumed feeds never repeat a sequence; this guards a replayed cache.
  if (envelope.sequence <= model.sequence) return model;
  const tracksUnseen = capabilities.includes("session.unseen");

  const folded = {
    ...fold(envelope.event, tracksUnseen, approvalSessionId)(model, envelope.occurredAt),
    sequence: envelope.sequence,
  };

  const listings = foldConstellationListings(model.listings, envelope.event);

  return listings === model.listings ? folded : applyListings(folded, listings);
};

export interface HostSnapshot {
  readonly sequence: Sequence;
  readonly workspaces: ReadonlyArray<Workspace>;
  readonly worktrees: ReadonlyArray<Worktree>;
  readonly sessions: ReadonlyArray<SessionEntry>;
  readonly constellations?: Parameters<typeof constellationListings>[0];
  readonly reviewCheckouts?: ReadonlyArray<ReviewCheckout>;
  readonly resources?: ReadonlyArray<HostResource>;
  readonly resourceLeases?: ReadonlyArray<ResourceLease>;
  /** Absent for a Client that didn't announce `schedules`. */
  readonly schedules?: ReadonlyArray<ScheduleData>;
}

const withSnapshotListings = (snapshot: HostSnapshot, model: HostModel) =>
  snapshot.constellations === undefined
    ? model
    : applyListings(model, constellationListings(snapshot.constellations));

const applySessionAttention = (
  model: HostModel,
  { sessionId, quietLead, sequence }: Extract<HostStreamItem, { _tag: "SessionAttention" }>
): HostModel => {
  const entry = model.sessions.get(sessionId);

  if (entry === undefined || sequence <= model.sequence) return model;

  return {
    ...model,
    sequence,
    sessions: withEntry(model.sessions, sessionId, { ...entry, quietLead }),
  };
};

/** A Snapshot resets the model; so does a cached one, marked `fromCache` by its caller. */
export const modelFromSnapshot = (snapshot: HostSnapshot): HostModel =>
  withSnapshotListings(snapshot, {
    sequence: snapshot.sequence,
    synchronized: false,
    fromCache: false,
    workspaces: new Map(snapshot.workspaces.map((w) => [w.id, w])),
    worktrees: new Map(snapshot.worktrees.map((w) => [w.id, w])),
    sessions: new Map(snapshot.sessions.map((s) => [s.session.id, entryOf(s)])),
    reviewCheckouts: new Map((snapshot.reviewCheckouts ?? []).map((c) => [c.id, c])),
    resources: resourcesFromSnapshot(snapshot.resources, snapshot.resourceLeases),
    schedules: schedulesFromSnapshot(snapshot.schedules),
    scheduleAlerts: [],
    listings: constellationListings(),
  });

export const applyHostItem = (
  model: HostModel,
  item: HostStreamItem,
  capabilities: HostCapabilities = []
): HostModel =>
  Match.value(item).pipe(
    Match.tagsExhaustive({
      Snapshot: (snapshot) => modelFromSnapshot(snapshot),
      Event: ({ envelope, approvalSessionId }) =>
        applyEnvelope(model, envelope, capabilities, approvalSessionId),
      SessionAttention: (item) => applySessionAttention(model, item),
      Synchronized: (): HostModel => ({ ...model, synchronized: true }),
    })
  );

export const applyHostItems = (
  model: HostModel,
  items: ReadonlyArray<HostStreamItem>,
  capabilities: HostCapabilities = []
) => items.reduce((next, item) => applyHostItem(next, item, capabilities), model);

/** Sessions of a Workspace, most recently updated first; archived ones left out. */
export const sessionsOf = (model: HostModel, workspaceId: string): ReadonlyArray<SessionEntry> =>
  [...model.sessions.values()]
    .filter((e) => e.session.workspaceId === workspaceId && e.session.state !== "archived")
    .sort((a, b) => b.session.updatedAt.localeCompare(a.session.updatedAt));

/** Pinned Workspaces, in the user's order. */
export const visibleWorkspaces = (model: HostModel): ReadonlyArray<Workspace> =>
  orderWorkspaces([...model.workspaces.values()].filter((w) => !w.hidden));
