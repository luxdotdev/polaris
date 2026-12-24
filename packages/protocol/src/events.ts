/**
 * Persisted domain events. The Daemon's event store is the source of truth;
 * every read model a Client sees is a projection of these.
 */
import { Effect, Schema } from "effect";
import { asideEventFields } from "./aside.ts";
import { commentEventFields } from "./comments.ts";
import { queuedTurnEventFields } from "./queuedTurns.ts";
import { constellationEventFields, resourceEventFields } from "./constellation/events.ts";
import { ConstellationId } from "./constellation/domain.ts";
import {
  DataSourceApproval,
  AgentSession,
  BackgroundTask,
  ApprovalDecision,
  Compaction,
  ApprovalRequest,
  ContextUsage,
  PermissionMode,
  SessionState,
  Subagent,
  Timestamp,
  Turn,
  TurnItem,
  Workspace,
  Worktree,
} from "./domain.ts";
import {
  CommandId,
  RequestId,
  ReviewCheckoutId,
  RiskFindingId,
  RiskSummaryId,
  Sequence,
  SessionId,
  SubagentId,
  TurnId,
  VulnerabilityId,
  WorkspaceId,
  WorktreeId,
} from "./ids.ts";
import {
  defaultStarter,
  SessionGrantKind,
  GrantScope,
  SessionStartLimit,
} from "./sessionGrants.ts";
import { Actor } from "./extensions.ts";
import { WorktreeSetupRun } from "./worktreeSetup.ts";
import { SuggestedReply } from "./suggestedReply.ts";
import { SessionSeenChangedFields } from "./unseen.ts";
import { notificationEventFields } from "./notification.ts";
import { vulnerabilityEventFields } from "./vulnerabilities.ts";
import { scheduleEventFields } from "./schedules.ts";
import {
  addedNullable,
  optionalNullable,
  ServiceTier,
  ModelId,
  ReasoningEffort,
} from "./models.ts";
import {
  FindingResolution,
  LayerRun,
  PullRequestRef,
  ReviewCheckout,
  ReviewCost,
  ReviewerRun,
  RiskFinding,
  RiskSummary,
  SummaryLayer,
  Walkthrough,
  Verdict,
  Severity,
} from "./review.ts";

export const DomainEvent = Schema.TaggedUnion({
  ...constellationEventFields,
  ...resourceEventFields,
  ...notificationEventFields,
  WorkspaceRegistered: { workspace: Workspace },
  WorkspaceUpdated: { workspace: Workspace },
  WorkspaceRemoved: { workspaceId: WorkspaceId },

  WorktreeDetected: { worktree: Worktree },
  WorktreeRemoved: { workspaceId: WorkspaceId, worktreeId: WorktreeId },

  /** `actor`: who sent the command, when the log records it (null before ENG-398). */
  SessionCreated: {
    session: AgentSession,
    actor: optionalNullable(Actor),
    starter: defaultStarter,
  },
  SessionGrantRemembered: {
    sessionId: SessionId,
    workspaceId: WorkspaceId,
    kind: SessionGrantKind,
    scope: GrantScope,
  },
  SessionStartLimitChanged: { sessionId: SessionId, limit: Schema.NullOr(SessionStartLimit) },
  HostSessionStartLimitChanged: { limit: SessionStartLimit },
  /**
   * The user revoked agents' access to a data source and its server (ADR 0091): what was allowed or
   * denied before it no longer counts. Left out of every stream; only the Daemon reads it.
   * With `earlier`, it logs late a revoke older Daemons kept out of the log: that one rule ended, if
   * it was decided at or before `through`, and nothing else changes.
   */
  DataAccessRevoked: {
    target: DataSourceApproval,
    earlier: Schema.optionalKey(
      Schema.Struct({ rule: Schema.Literals(["target", "server"]), through: Sequence })
    ),
  },
  SessionStateChanged: {
    sessionId: SessionId,
    state: SessionState,
    reason: Schema.NullOr(Schema.String),
    /** Entering Limited: when the usage limit resets, null when unknown. */
    resetsAt: optionalNullable(Timestamp),
    /** The seat at the quota stop, or null for a plain Agent Session. */
    resetSeat: optionalNullable(Schema.String),
    /** Only set when the hold was inferred entirely from Claude five-hour windows. */
    fiveHourLimitAt: Schema.optionalKey(Timestamp),
  },
  SessionRenamed: { sessionId: SessionId, title: Schema.String },
  /** `PinSession`: when it was pinned, or null when unpinned (capability `session.pin`). */
  SessionPinned: { sessionId: SessionId, pinnedAt: Schema.NullOr(Timestamp) },
  /** `MarkSessionSeen`: Unseen cleared (capability `session.unseen`, ADR 0140). */
  SessionSeenChanged: SessionSeenChangedFields,
  /** `SetResumeAtReset` (capability `session.limited`). */
  SessionResumeAtResetChanged: { sessionId: SessionId, resumeAtReset: Schema.Boolean },
  SessionCursorUpdated: { sessionId: SessionId, harnessCursor: Schema.String },
  SessionPermissionModeChanged: { sessionId: SessionId, permissionMode: PermissionMode },
  /** `SetModel`: the Model and effort the next Turns run on. */
  SessionModelChanged: {
    sessionId: SessionId,
    model: Schema.NullOr(ModelId),
    effort: Schema.NullOr(ReasoningEffort),
    serviceTier: Schema.optionalKey(Schema.NullOr(ServiceTier)),
    /** Absent keeps the session's Daybreak, as in events from before it (ADR 0147). */
    daybreak: Schema.optionalKey(Schema.Boolean),
  },

  /** The Harness reported how full the context window is (see `AgentSession.contextUsage`). */
  SessionSetupChanged: { sessionId: SessionId, setup: WorktreeSetupRun },
  SessionContextUsed: { sessionId: SessionId, usage: ContextUsage },
  /** The Harness compacted the context window (see `AgentSession.lastCompaction`). */
  SessionCompacted: { sessionId: SessionId, compaction: Compaction },
  /** A Suggested Reply for after `reply.turnId` (capability `sessions.suggested-replies`). */
  SessionReplySuggested: { sessionId: SessionId, reply: SuggestedReply },
  /** Asides (`aside.ts`, capability `session.asides`): no Turn, Session State or approval changes. */
  ...asideEventFields,
  SessionChildStopChanged: { sessionId: SessionId, pending: Schema.Boolean },
  SessionBackgroundTasksChanged: {
    sessionId: SessionId,
    tasks: Schema.Array(BackgroundTask),
    /** Finished tasks' reports wait for a Turn (capability `session.background-reports`). */
    reportsPending: Schema.Boolean.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(false)),
      Schema.withConstructorDefault(Effect.succeed(false))
    ),
  },
  /**
   * An accepted `BackgroundCommand` the live Harness couldn't carry out: nothing was left to move,
   * or it refused (capability `session.background-command-failed`). Clients show `reason`.
   */
  SessionBackgroundCommandFailed: {
    sessionId: SessionId,
    itemId: Schema.NullOr(Schema.String),
    reason: Schema.String,
  },

  TurnStarted: { turn: Turn, actor: optionalNullable(Actor) },
  TurnItemCompleted: {
    sessionId: SessionId,
    turnId: TurnId,
    item: TurnItem,
    /** Set when the item is a Subagent's own, not the Turn's. */
    subagentId: addedNullable(SubagentId),
  },
  /**
   * `Interrupt` asked the Turn in flight to stop (capability `session.interrupt-requested`); its
   * `TurnEnded` is the answer. Folded into `Turn.interruptRequestedAt`.
   */
  InterruptRequested: { sessionId: SessionId, turnId: TurnId, requestedAt: Timestamp },
  /**
   * The grace ran out and closing the Harness would not stop the Turn (a shared Harness server):
   * the Turn stays `working` until the Harness ends it or `Interrupt { force }` restarts the
   * server (capability `session.interrupt-requested`). Folded into `Turn.interruptUnconfirmedAt`.
   */
  InterruptUnconfirmed: { sessionId: SessionId, turnId: TurnId, at: Timestamp },
  TurnEnded: {
    turn: Turn,
    /** The Daemon observed the reply preview; older ends defaulted a missing preview to null. */
    replyPreviewKnown: Schema.optionalKey(Schema.Literal(true)),
    /** An own AssistantMessage existed even though none produced a preview. */
    replyWithoutPreview: Schema.optionalKey(Schema.Literal(true)),
  },

  /** A Subagent began work in a Turn (capability `session.subagents`). */
  SubagentStarted: { subagent: Subagent },
  /** It finished, failed, or the Harness went away first (`interrupted`). */
  SubagentEnded: { subagent: Subagent },

  ApprovalRequested: { request: ApprovalRequest },
  ApprovalResolved: {
    sessionId: SessionId,
    requestId: RequestId,
    decision: ApprovalDecision,
    /** Label of the Client device that answered first. */
    resolvedBy: Schema.String,
    actor: optionalNullable(Actor),
  },
  /**
   * The request went away without a Client answering it: the Harness withdrew
   * it (the Turn ended or was interrupted, or the terminal UI answered it), or
   * the Daemon did (restart, crash, upgrade). Logs written before this event
   * existed record the same thing as `ApprovalResolved` with a `Deny` decision
   * and `resolvedBy` "Harness" or "Daemon"; both decode and project alike.
   */
  ApprovalWithdrawn: {
    sessionId: SessionId,
    requestId: RequestId,
    withdrawnBy: Schema.Literals(["harness", "daemon"]),
    reason: Schema.String,
  },

  CheckpointRecorded: {
    sessionId: SessionId,
    turnId: TurnId,
    ref: Schema.String,
    commit: Schema.String,
  },

  // ── Review (protocol README, "Review") ──

  /** `AcceptTurns`: the Turns through `throughIndex` are accepted (capability `session.accept`). */
  TurnsAccepted: {
    sessionId: SessionId,
    throughTurnId: TurnId,
    throughIndex: Schema.Int,
    /** That Turn's `userTurnNumber` (capability `session.user-turns`); null when unknown. */
    throughUserTurn: optionalNullable(Schema.Int),
    revertLaterTurns: Schema.Boolean,
    /** Label of the Client device that accepted. */
    acceptedBy: Schema.String,
  },
  /** The working tree was restored to `toTurnId`'s after-checkpoint, undoing the Turns listed. */
  TurnsReverted: {
    sessionId: SessionId,
    toTurnId: TurnId,
    revertedTurnIds: Schema.Array(TurnId),
    checkpoint: Schema.String,
  },
  SessionPullRequestLinked: { sessionId: SessionId, pullRequest: PullRequestRef },

  /** Review Checkouts (capability `review.checkouts`): the whole checkout each time. */
  ReviewCheckoutOpened: { checkout: ReviewCheckout },
  ReviewCheckoutChanged: { checkout: ReviewCheckout },
  ReviewCheckoutRemoved: { checkoutId: ReviewCheckoutId, workspaceId: WorkspaceId },

  /**
   * Risk Summaries and Verdicts: review-only, left out of the Host stream and
   * served by `review.riskSummary` / `review.watchRiskSummary` / `review.verdicts`.
   */
  RiskSummaryStarted: { summary: RiskSummary },
  RiskSummaryLayerChanged: {
    summaryId: RiskSummaryId,
    layer: SummaryLayer,
    run: LayerRun,
    /** Walkthrough metadata does not change a Rules or Agent layer. */
    walkthrough: Schema.optionalKey(Walkthrough),
    deltaWalkthrough: Schema.optionalKey(Walkthrough),
  },
  /** Adds Findings, or replaces those with the same id (a Reviewer follow-up revising one). */
  RiskFindingsRecorded: { summaryId: RiskSummaryId, findings: Schema.Array(RiskFinding) },
  /** The Finding is on a change that fixes the Vulnerability: it points at it and takes its Severity. */
  RiskFindingLinked: {
    summaryId: RiskSummaryId,
    findingId: RiskFindingId,
    vulnerabilityId: VulnerabilityId,
    severity: Severity,
    /** Set when a linked record's Severity rose or it was merged: applies only while the Finding points at this one. */
    follows: Schema.optionalKey(VulnerabilityId),
  },
  RiskFindingResolved: {
    summaryId: RiskSummaryId,
    findingId: RiskFindingId,
    resolution: FindingResolution,
    note: Schema.NullOr(Schema.String),
  },
  RiskSummaryEnded: {
    summaryId: RiskSummaryId,
    status: Schema.Literals(["completed", "failed"]),
    reviewer: Schema.NullOr(ReviewerRun),
    cost: Schema.NullOr(ReviewCost),
    note: Schema.NullOr(Schema.String),
  },
  VerdictRecorded: { verdict: Verdict },

  /** Comments (ADR 0113; capability `session.comments`), on their session's stream. */
  ...commentEventFields,

  /** Queued Turns (capability `session.queued-turns`), on their session's stream. */
  ...queuedTurnEventFields,

  /** Vulnerabilities and Sweeps (ADR 0123): left out of the Host stream, served by `vulnerabilities.watch`. */
  ...vulnerabilityEventFields,

  /** Schedules (ADR 0145; capability `schedules`), on the Host stream. */
  ...scheduleEventFields,
});

export type DomainEvent = typeof DomainEvent.Type;

/** Which stream an event belongs to. Host-level events use `host`. */
export const StreamKey = Schema.TaggedUnion({
  host: {},
  session: { sessionId: SessionId },
  constellation: { constellationId: ConstellationId },
});

export type StreamKey = typeof StreamKey.Type;

export class EventEnvelope extends Schema.Class<EventEnvelope>("EventEnvelope")({
  sequence: Sequence,
  occurredAt: Timestamp,
  commandId: Schema.NullOr(CommandId),
  event: DomainEvent,
}) {}
