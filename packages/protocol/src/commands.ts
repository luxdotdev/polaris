/**
 * Commands a Client dispatches to a Daemon. Each carries a Client-chosen
 * `commandId`; the Daemon stores a receipt so a retried command is applied once.
 * An ack means "intent recorded", not "the Harness finished".
 */
import { WorktreeSetup } from "./worktreeSetup.ts";
import { Schema } from "effect";
import { ApprovalDecision, PermissionMode, SessionOrigin } from "./domain.ts";
import { HarnessKind } from "./harnesses.ts";
import { CommentAnchor } from "./comments.ts";
import { MarkSessionSeenFields } from "./unseen.ts";
import {
  AttachmentId,
  CommandId,
  CommentId,
  RequestId,
  ReviewCheckoutId,
  RiskFindingId,
  RiskSummaryId,
  Sequence,
  SessionId,
  SubagentId,
  TurnId,
  VerdictId,
  WorkspaceId,
} from "./ids.ts";
import { addedNullable, ServiceTier, ModelId, ReasoningEffort } from "./models.ts";
import {
  FeedbackBatch,
  PullRequestRef,
  ReviewSubject,
  VerdictReason,
  VerdictScope,
  VerdictThumb,
} from "./review.ts";

export const SessionPlacement = Schema.TaggedUnion({
  /** Work directly in the Workspace directory (the default). */
  InPlace: {},
  /** Create a new Worktree at `<worktreeRoot>/<branch>`. */
  NewWorktree: { branch: Schema.String, baseRef: Schema.NullOr(Schema.String) },
  /** Use a Worktree that already exists. */
  ExistingWorktree: { path: Schema.String },
  /** Work in a Review Checkout: the Reviewer's own read-only session (capability `review.risk-summary`). */
  ReviewCheckout: { checkoutId: ReviewCheckoutId },
});

export type SessionPlacement = typeof SessionPlacement.Type;

/**
 * How a registered directory came to be: Polaris `created` or `cloned` it for the user, or it
 * was `existing`. Older Daemons drop the key and register it as existing (ADR 0124).
 */
export const WorkspaceOrigin = Schema.Literals(["created", "cloned", "existing"]);

export type WorkspaceOrigin = typeof WorkspaceOrigin.Type;

export const Command = Schema.TaggedUnion({
  RegisterWorkspace: {
    path: Schema.String,
    name: Schema.NullOr(Schema.String),
    /** Absent means `existing`. */
    origin: Schema.optionalKey(WorkspaceOrigin),
  },
  SetWorktreeSetup: { workspaceId: WorkspaceId, setup: Schema.NullOr(WorktreeSetup) },
  SetWorkspaceHidden: { workspaceId: WorkspaceId, hidden: Schema.Boolean },
  /** Puts it right before `before`, or last when null (capability `workspace.order`). */
  MoveWorkspace: { workspaceId: WorkspaceId, before: Schema.NullOr(WorkspaceId) },
  RemoveWorkspace: { workspaceId: WorkspaceId },

  StartSession: {
    sessionId: SessionId,
    workspaceId: WorkspaceId,
    harness: HarnessKind,
    placement: SessionPlacement,
    permissionMode: PermissionMode,
    /** The initial Model and effort; null for the Harness's and the Model's defaults. */
    model: Schema.NullOr(ModelId),
    effort: addedNullable(ReasoningEffort),
    serviceTier: Schema.optionalKey(Schema.NullOr(ServiceTier)),
    /** Daybreak for the session's Turns (capability `session.daybreak`, ADR 0147); absent is off. */
    daybreak: Schema.optionalKey(Schema.Boolean),
    prompt: Schema.String,
    attachments: Schema.Array(AttachmentId),
    /** Set by the Daemon's Reviewer and walkthrough; never by a Client. */
    origin: Schema.optionalKey(Schema.NullOr(SessionOrigin)),
    /** The Review a Reviewer's or walkthrough's session is for; set by the Daemon only. */
    reviewSubject: Schema.optionalKey(Schema.NullOr(ReviewSubject)),
  },
  /**
   * A new Turn. In a shared session with a Turn in flight it joins the queue instead
   * (`TurnQueued`, capability `session.queued-turns`) and starts when the Turns ahead end.
   * With `queue: true`, wait even behind a Harness-started Turn instead of steering it.
   */
  SendTurn: {
    sessionId: SessionId,
    prompt: Schema.String,
    attachments: Schema.Array(AttachmentId),
    queue: Schema.optionalKey(Schema.Boolean),
  },
  /**
   * Take a queued Turn out of the session's queue (capability `session.queued-turns`): its
   * author or the owner (`mayChangeQueuedTurn`). Refused once it started.
   */
  CancelQueuedTurn: { sessionId: SessionId, turnId: TurnId },
  /**
   * Start the head of a paused queue: an interrupted Turn leaves the Turns behind it queued
   * and the session Idle until someone holding `turn` resumes it.
   */
  ResumeQueue: { sessionId: SessionId },
  /** Change a queued Turn's prompt, keeping its place: its author or the owner. */
  EditQueuedTurn: { sessionId: SessionId, turnId: TurnId, prompt: Schema.String },
  /**
   * Run `command` in the session's directory as a new Turn (capability `session.shell-command`,
   * where the Harness `runsShellCommands`): the Daemon runs it, then the agent reads its output.
   */
  RunShellCommand: { sessionId: SessionId, command: Schema.String },
  /**
   * Compact an Idle or Dormant session's context window, as a Turn marked `idleCompaction`
   * (capability `sessions.idle-compaction`). The Daemon's idle compaction sends it.
   */
  CompactSession: { sessionId: SessionId },
  /**
   * Add guidance to the Turn in flight without interrupting it, where the Harness supports it.
   * `attachments` need capability `session.steer-attachments` and a Harness whose
   * `HarnessModels.steersAttachments` is true; otherwise a Client queues the draft as a follow-up.
   */
  Steer: {
    sessionId: SessionId,
    text: Schema.String,
    attachments: Schema.optionalKey(Schema.Array(AttachmentId)),
  },
  /**
   * Take back a steer the agent hasn't read yet (capability `session.recall-steer`). `steerId`
   * is the `commandId` its `Steer` was dispatched with. It commits nothing: `dispatch` answers
   * with `recall`, `withdrawn` or `taken-in` (`SteerRecall`). Refused with no Turn in flight.
   */
  RecallSteer: { sessionId: SessionId, steerId: CommandId },
  /**
   * Stop the Turn in flight. Recorded at once as `InterruptRequested` (`Turn.interruptRequestedAt`).
   * A Harness that doesn't end the Turn within a short grace is closed and the Turn ends
   * Interrupted, where closing stops its work; on a shared Harness server the Turn stays working
   * (`Turn.interruptUnconfirmedAt`). `force` is accepted only then: it restarts that server, which
   * also ends every other session's Turn on it, and ends this Turn Interrupted. `turnId` names the
   * Turn the Client means (ENG-1685): refused when another Turn is the one in flight, so a Stop
   * sent from a stale view can't stop a Turn it never showed. Without it, the Turn in flight; a
   * Daemon from before it ignores the field.
   */
  Interrupt: {
    sessionId: SessionId,
    force: Schema.optionalKey(Schema.Boolean),
    turnId: Schema.optionalKey(TurnId),
  },
  /**
   * Stop background work that outlived its Turn (`AgentSession.backgroundTasks`): the
   * tasks named, or every one when null (capability `session.stop-background`).
   */
  StopBackgroundTasks: {
    sessionId: SessionId,
    taskIds: Schema.NullOr(Schema.Array(Schema.String)),
  },
  /**
   * Move a command the Turn is waiting on into the background, as Ctrl-B does in Claude
   * Code: the one item named, or every one when null (capability `session.background-command`).
   */
  BackgroundCommand: { sessionId: SessionId, itemId: Schema.NullOr(Schema.String) },
  /**
   * Stop one working Subagent, foreground or background; its Turn goes on (capability
   * `session.stop-subagent`). Refused where the Harness can't (`HarnessModels.stopsSubagents`).
   */
  StopSubagent: { sessionId: SessionId, subagentId: SubagentId },
  /** Continue an Interrupted Turn after a Daemon restart. Never done automatically. */
  Continue: { sessionId: SessionId },
  /** Send a Failed Turn's prompt and attachments again, as a new Turn. */
  Retry: { sessionId: SessionId },
  RespondToApproval: {
    sessionId: SessionId,
    requestId: RequestId,
    decision: ApprovalDecision,
  },
  RenameSession: { sessionId: SessionId, title: Schema.String },
  /** Pin the session to the top of the list, or unpin it (capability `session.pin`). */
  PinSession: { sessionId: SessionId, pinned: Schema.Boolean },
  /** The user looked at the session on a Client: it is no longer Unseen (capability `session.unseen`). */
  MarkSessionSeen: MarkSessionSeenFields,
  /** Continue the session on its own when its usage limit resets (capability `session.limited`). */
  SetResumeAtReset: { sessionId: SessionId, resumeAtReset: Schema.Boolean },
  SetPermissionMode: { sessionId: SessionId, permissionMode: PermissionMode },
  /**
   * The Model and effort for the next Turns (capability `session.set-model`).
   * Only between Turns, and only where the Harness can switch Model mid-session;
   * otherwise fork with the new Model.
   */
  SetSessionStartLimit: {
    sessionId: SessionId,
    limit: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  },
  SetModel: {
    sessionId: SessionId,
    model: Schema.NullOr(ModelId),
    effort: Schema.NullOr(ReasoningEffort),
    serviceTier: Schema.optionalKey(Schema.NullOr(ServiceTier)),
    /** Daybreak for the next Turns (capability `session.daybreak`); absent keeps the session's. */
    daybreak: Schema.optionalKey(Schema.Boolean),
  },
  ForkSession: {
    sessionId: SessionId,
    fromSessionId: SessionId,
    fromTurnId: TurnId,
    harness: HarnessKind,
    /** Null keeps the parent's Model and effort for the same Harness, else the defaults. */
    model: addedNullable(ModelId),
    effort: addedNullable(ReasoningEffort),
    serviceTier: Schema.optionalKey(Schema.NullOr(ServiceTier)),
    /** Absent keeps the parent's Daybreak for the same Harness and Model, else off. */
    daybreak: Schema.optionalKey(Schema.Boolean),
  },
  /** Archive removes the session's Worktree but keeps its branch; unmerged branches are never deleted. */
  ArchiveSession: { sessionId: SessionId, deleteMergedBranch: Schema.Boolean },
  UnarchiveSession: { sessionId: SessionId },
  /** Hand the session to the Harness's own terminal UI (In Terminal). */
  OpenInTerminal: { sessionId: SessionId },
  /** Take the session back from the terminal UI. */
  ReturnFromTerminal: { sessionId: SessionId },

  // ── Review (protocol README, "Review") ──

  /**
   * Send a Review's feedback batch as one Turn (capability `session.feedback`):
   * accepted where `SendTurn` is, with `feedbackPrompt(feedback)` as its prompt. With a Turn
   * in flight it waits in the session's queue (`queuedTurns.ts`), whether or not it is shared.
   */
  SendFeedback: {
    sessionId: SessionId,
    feedback: FeedbackBatch,
    attachments: Schema.Array(AttachmentId),
    /**
     * Comments of this session to send with the Turn (capability `session.comments`), after
     * the batch's own, in this order. Refused when one is unknown, queued or already sent; the
     * Turn records them (`Turn.commentIds`) and each keeps its author.
     */
    commentIds: Schema.optionalKey(Schema.Array(CommentId)),
  },

  // ── Comments (ADR 0113; capability `session.comments`) ──

  /** Add a Comment to the session. Changes no Session State and reaches no Harness. */
  AddComment: {
    sessionId: SessionId,
    commentId: CommentId,
    anchor: CommentAnchor,
    body: Schema.String,
  },
  /** Change a Comment's text: its author only, and only until it is sent. */
  EditComment: { sessionId: SessionId, commentId: CommentId, body: Schema.String },
  /** Resolve a Comment: its author, the owner or a Contributor (`mayResolveComment`). */
  ResolveComment: { sessionId: SessionId, commentId: CommentId },
  /** Reopen a resolved Comment: whoever may resolve it. */
  ReopenComment: { sessionId: SessionId, commentId: CommentId },
  /**
   * Accept the session's Turns through `throughTurnId`, a contiguous prefix
   * (capability `session.accept`). Refused with a Turn in flight or for a Turn
   * before one already accepted. `revertLaterTurns` restores the working tree
   * to that Turn's after-checkpoint, undoing the Turns after it.
   */
  AcceptTurns: { sessionId: SessionId, throughTurnId: TurnId, revertLaterTurns: Schema.Boolean },
  /** The pull request the accepted work was opened as; it archives the session once merged. */
  LinkPullRequest: { sessionId: SessionId, pullRequest: PullRequestRef },

  /**
   * Open a Review Checkout (capability `review.checkouts`). `head` and `base`
   * are the code host's commits for a pull request; null for Agent Session
   * Turns, whose checkpoints the Daemon reads.
   */
  OpenReviewCheckout: {
    checkoutId: ReviewCheckoutId,
    workspaceId: WorkspaceId,
    subject: ReviewSubject,
    head: Schema.NullOr(Schema.String),
    base: Schema.NullOr(Schema.String),
  },
  /** The code host reports the pull request's current head and base; a new head makes it stale. */
  ReportReviewHead: { checkoutId: ReviewCheckoutId, head: Schema.String, base: Schema.String },
  /** Move the checkout to the latest head. `discardChanges` drops local edits first. */
  UpdateReviewCheckout: { checkoutId: ReviewCheckoutId, discardChanges: Schema.Boolean },
  /** Remove it: the pull request merged or closed (the Client detects it), or the user asked. */
  RemoveReviewCheckout: {
    checkoutId: ReviewCheckoutId,
    reason: Schema.Literals(["merged", "closed", "user"]),
  },
  /** A thumbs-up or thumbs-down on a Risk Finding (capability `review.verdicts`). */
  RecordVerdict: {
    verdictId: VerdictId,
    summaryId: RiskSummaryId,
    findingId: RiskFindingId,
    thumb: VerdictThumb,
    reasons: Schema.Array(VerdictReason),
    text: Schema.NullOr(Schema.String),
    scope: VerdictScope,
  },
});

export type Command = typeof Command.Type;

/**
 * What became of a recalled steer (`RecallSteer`). `withdrawn`: the Harness dropped it and
 * the agent never reads it. `taken-in`: it was too late, or the Harness can't take a steer
 * back; the agent reads it, or already has, and its Turn shows it as a `UserMessage` item.
 */
export const SteerRecall = Schema.Literals(["withdrawn", "taken-in"]);

export type SteerRecall = typeof SteerRecall.Type;

/** What `dispatch` answers once the command's intent is recorded. */
export const DispatchAck = Schema.Struct({
  sequence: Schema.NullOr(Sequence),
  /** `RecallSteer` only: what became of the steer. Absent when a retried recall's answer is gone. */
  recall: Schema.optionalKey(SteerRecall),
});

export type DispatchAck = typeof DispatchAck.Type;
