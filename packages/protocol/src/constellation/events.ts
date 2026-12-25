import { Effect, Schema } from "effect";
import { Actor } from "../extensions.ts";
import { HostId, RequestId, SessionId, TurnId, Timestamp } from "../ids.ts";
import { optionalNullable } from "../models.ts";
import {
  AttemptWaiting,
  ConstellationCommand,
  MessageAuthority,
  MessageHold,
  MessageRoute,
  MessageTarget,
} from "./commands.ts";
import {
  Attempt,
  HarnessSelection,
  AttemptId,
  Claim,
  Constellation,
  ConstellationFinding,
  ConstellationId,
  ConstellationNotification,
  ConstellationState,
  EvidenceTier,
  FailureKind,
  HostResource,
  LoopBasis,
  LoopMembership,
  LoopCheckProcess,
  LoopCheckRun,
  LoopCheckSettlement,
  LoopReading,
  LoopStop,
  ResourceLease,
  Revision,
  RoundNumber,
  StallAudit,
  Task,
  TaskDefinition,
  TaskId,
  ExitCondition,
} from "./domain.ts";
import { CheckReceipt } from "./receipts.ts";
import { InspectionRoute, InspectionVerdict, LogbookNoteAuthor } from "./logbook.ts";

/** A boolean added after logs were written: absent decodes and constructs as false. */
const addedFalse = Schema.Boolean.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(false)),
  Schema.withConstructorDefault(Effect.succeed(false))
);

const graph = { constellationId: ConstellationId, revision: Revision };

const attempt = { ...graph, attemptId: AttemptId, attemptRevision: Revision };

const task = { ...graph, taskId: TaskId, taskRevision: Revision };

const loop = { ...graph, taskId: TaskId, round: RoundNumber, at: Timestamp };

const role = Schema.Literals(["user", "lead"]);

const loopActor = { by: role, actor: optionalNullable(Actor) };

const planAuthor = { by: Schema.optionalKey(role) };

/** Field sets shared with DomainEvent so persisted and streamed events use one codec. */
export const constellationEventFields = {
  ConstellationStarted: { ...graph, constellation: Schema.suspend(() => Constellation) },
  /** `by`: who paused it, on a pause only (ENG-1640); absent on older events. */
  ConstellationStateChanged: { ...graph, state: ConstellationState, by: Schema.optionalKey(role) },
  LeadHandoverRequested: {
    ...graph,
    requestId: Schema.String,
    from: SessionId,
    summary: Schema.String,
    interrupt: Schema.Boolean,
    selection: optionalNullable(Schema.suspend(() => HarnessSelection)),
  },
  LeadHandoverCancelled: { ...graph, requestId: Schema.String, reason: Schema.String },
  LeadChanged: {
    ...graph,
    from: SessionId,
    to: SessionId,
    summary: Schema.String,
    requestId: optionalNullable(Schema.String),
  },
  /**
   * The lead branch moved, and the Lead's checkout when `leadCheckout` names one (ADR 0099).
   * `unmerged`: accepted Tasks whose heads the new branch does not contain.
   */
  LeadTargetChanged: {
    ...graph,
    branch: Schema.NonEmptyString,
    leadCheckout: optionalNullable(Schema.NonEmptyString),
    unmerged: Schema.Array(TaskId),
  },
  TaskDeclared: { ...graph, ...planAuthor, task: Schema.suspend(() => Task) },
  TaskEdited: { ...graph, ...planAuthor, task: Schema.suspend(() => Task) },
  TaskCanceled: { ...task, ...planAuthor },
  TaskProposed: {
    ...graph,
    proposalId: Schema.String,
    by: AttemptId,
    task: Schema.suspend(() => TaskDefinition),
  },
  ProposalAccepted: { ...graph, proposalId: Schema.String, task: Schema.suspend(() => Task) },
  ProposalDeclined: {
    ...graph,
    proposalId: Schema.String,
    reason: Schema.String,
    // Absent in older logs; null means the user rather than the Lead authored the reason.
    authorSessionId: Schema.optionalKey(Schema.NullOr(SessionId)),
  },
  /** `actor` on what the user does: a Teammate acting through a Share; null for the owner. */
  AttemptStarted: {
    ...graph,
    attempt: Schema.suspend(() => Attempt),
    ...planAuthor,
    actor: optionalNullable(Actor),
  },
  AttemptProgressed: {
    ...attempt,
    note: Schema.String,
    completed: optionalNullable(Revision),
    total: optionalNullable(Revision),
    waiting: optionalNullable(AttemptWaiting),
  },
  AttemptClaimed: { ...attempt, claim: Schema.suspend(() => Claim) },
  ClaimApproved: {
    ...attempt,
    by: Schema.Literal("user"),
    at: Timestamp,
    actor: optionalNullable(Actor),
  },
  ClaimHandedUp: { ...attempt, reason: optionalNullable(Schema.String), at: Timestamp },
  AttemptBlocked: {
    ...attempt,
    on: Schema.Array(TaskId),
    reason: Schema.NonEmptyString,
    at: Timestamp,
  },
  AttemptUnblocked: {
    ...attempt,
    cause: Schema.Literals(["Accepted", "Lead"]),
    at: Timestamp,
    /** A same-Host unblock witness that the older batch prefix left queued. */
    queuedInputId: Schema.optionalKey(Schema.String),
  },
  AttemptNudged: { ...attempt, at: Timestamp },
  AttemptInterrupted: {
    ...graph,
    attemptId: AttemptId,
    turnId: TurnId,
    interruptionId: Schema.String,
    eligible: Schema.Boolean,
    at: Timestamp,
  },
  AttemptStale: { ...graph, attemptId: AttemptId, hostId: HostId, at: Timestamp },
  AttemptFresh: { ...graph, attemptId: AttemptId, at: Timestamp },
  AttemptAccepted: {
    ...attempt,
    by: Schema.optionalKey(role),
    mergedHead: Schema.String,
    /** Before this stamp, replay recovers membership from the Attempt's dispatch. */
    acceptedInLoop: Schema.optionalKey(Schema.NullOr(LoopMembership)),
    receipts: Schema.Array(Schema.suspend(() => CheckReceipt)),
    evidence: EvidenceTier,
    /** Absent on events written before Accept recorded its merge's findings. */
    findings: Schema.optionalKey(Schema.Array(ConstellationFinding)),
    /**
     * The labels of receipts that failed, kept only where a Loop's exit condition reads the
     * Round's checks: there a failed check is accepted, and the Loop runs another Round.
     */
    failedChecks: Schema.optionalKey(Schema.Array(Schema.String)),
  },
  /** `by` is null on events written before it was recorded. */
  AttemptRejected: {
    ...attempt,
    reason: Schema.String,
    by: optionalNullable(Schema.Literals(["user", "lead", "inspector"])),
    actor: optionalNullable(Actor),
  },
  /**
   * A Claim arrived on a Task marked for Inspection (ADR 0119): the Daemon starts `sessionId`
   * as its Inspector and holds the Claim from the Lead. `accept` is the Task's grant then.
   */
  InspectionStarted: {
    ...attempt,
    inspectionId: Schema.NonEmptyString,
    sessionId: SessionId,
    head: Schema.NonEmptyString,
    accept: Schema.Boolean,
    at: Timestamp,
  },
  /**
   * The Inspector's verdict and where it went. `mergeRefusal` is set when a granted Accept
   * could not merge, so the approval went to the Lead instead.
   */
  InspectionRecorded: {
    ...attempt,
    inspectionId: Schema.NonEmptyString,
    verdict: InspectionVerdict,
    route: InspectionRoute,
    reason: Schema.String,
    mergeRefusal: optionalNullable(Schema.String),
    at: Timestamp,
  },
  /**
   * An Inspection ended with no verdict: a new Claim or a review by the Lead or user superseded
   * it, or its Inspector was lost. A lost one releases the Claim to the Lead.
   */
  InspectionEnded: {
    ...attempt,
    inspectionId: Schema.NonEmptyString,
    cause: Schema.Literals(["claim", "review", "lost"]),
    reason: Schema.String,
    at: Timestamp,
  },
  AttemptSettled: {
    ...attempt,
    outcome: Schema.Literals(["lost", "failed"]),
    reason: Schema.String,
    /** Classified from the Harness failure; null for a commanded or lost settle. */
    failureKind: optionalNullable(FailureKind),
    /** A capacity failure's Plan Limit reset, when known. Nothing redispatches at it. */
    resetsAt: optionalNullable(Timestamp),
  },
  GatePromoted: task,
  NotificationQueued: {
    ...graph,
    notification: Schema.suspend(() => ConstellationNotification),
    /** A restart requeues an open Lead question without asking it again. */
    replayedQuestion: Schema.optionalKey(Schema.Literal(true)),
  },
  /** `steered` lands the digest in the Lead's working Turn; otherwise `turnId` is a new Turn. */
  LeadNotified: {
    ...graph,
    leadSessionId: SessionId,
    items: Schema.Array(Schema.String),
    turnId: TurnId,
    steered: addedFalse,
    /** A stall audit delivered with (or instead of) items; null when nothing stalled. */
    audit: optionalNullable(Schema.suspend(() => StallAudit)),
  },
  OperatorMessageSent: {
    ...graph,
    id: Schema.String,
    authority: MessageAuthority,
    target: Schema.suspend(() => MessageTarget),
    text: Schema.String,
    questionId: optionalNullable(Schema.String),
    actor: optionalNullable(Actor),
    /** Who sent it; null on events written before it was recorded. */
    by: optionalNullable(Schema.Literals(["user", "lead", "navigator"])),
    /** The Daemon identified an unfiled user question in this ended Lead Turn. */
    detectedQuestion: Schema.optionalKey(Schema.Struct({ turnId: TurnId, endedAt: Timestamp })),
    /** An internal correction for choices the Navigator put in Turn text. */
    navigatorReask: Schema.optionalKey(Schema.Literal(true)),
    /** The Lead's Harness question this relays; it wakes the Navigator only while that is pending. */
    harnessRequestId: Schema.optionalKey(RequestId),
    amend: Schema.optionalKey(Schema.Literal(true)),
  },
  WorkerInputDelivered: {
    ...graph,
    id: Schema.String,
    sessionId: SessionId,
    at: Timestamp,
    /** The local Turn that took the input, including steers to a working Turn. */
    turnId: Schema.optionalKey(TurnId),
  },
  /** An operator message no live recipient can hear yet; `hold` says what releases it. */
  OperatorMessageHeld: { ...graph, id: Schema.String, hold: Schema.suspend(() => MessageHold) },
  /** A held message's recipient, chosen before anything is sent; only that Session's ack counts. */
  OperatorMessageRouted: {
    ...graph,
    id: Schema.String,
    sessionId: SessionId,
    route: Schema.suspend(() => MessageRoute),
  },
  /** `reason` says why a message closed undelivered (a held message's Task was canceled). */
  OperatorMessageResolved: { ...graph, id: Schema.String, reason: optionalNullable(Schema.String) },
  PeerMessage: { ...graph, from: AttemptId, to: AttemptId, text: Schema.String },
  /**
   * A note on a Task's Logbook (ADR 0119): record only, delivered to no one. `attemptId` is the
   * Task's latest Attempt when it was written, or null before the first.
   */
  LogbookNoted: {
    ...graph,
    id: Schema.NonEmptyString,
    taskId: TaskId,
    attemptId: Schema.NullOr(AttemptId),
    author: LogbookNoteAuthor,
    text: Schema.NonEmptyString,
    actor: optionalNullable(Actor),
  },
  /** A session became the Constellation's Navigator (ADR 0124). */
  NavigatorAttached: { ...graph, sessionId: SessionId, kickoffTurnId: Schema.optionalKey(TurnId) },
  /** The Navigator became a plain session again. */
  NavigatorReleased: {
    ...graph,
    sessionId: SessionId,
    reason: Schema.Literals(["completed", "canceled", "archived"]),
    /** New completions owe one last Watch Turn; old releases do not open a window. */
    finalWatch: Schema.optionalKey(Schema.Boolean),
  },
  /** Lead Turn ends whose text did not contain an unfiled user question. */
  LeadProseChecked: {
    ...graph,
    ends: Schema.Array(
      Schema.Struct({
        turnId: TurnId,
        endedAt: Timestamp,
        readableWithoutPreview: Schema.Boolean,
      })
    ),
  },
  /** A Watch Turn began, or the Daemon recorded delivery into one already working. */
  NavigatorWatched: {
    ...graph,
    navigatorSessionId: SessionId,
    turnId: TurnId,
    leadTurnIds: Schema.Array(TurnId),
    steered: Schema.Boolean,
    /** The delivery clock: absent on watches written before the digest ceiling. */
    at: Schema.optionalKey(Timestamp),
    /** No phase on a successful receipt or a Watch Turn start. */
    phase: Schema.optionalKey(Schema.Literals(["prepared", "refused", "recovered"])),
    /** The steer preparation that this settles, or the recovery that a Watch Turn redelivers. */
    preparedRevision: Schema.optionalKey(Revision),
    /** Only the rendered page is eligible for coverage; older standalone receipts omit this. */
    prefix: Schema.optionalKey(
      Schema.Struct({
        snapshotRevision: Revision,
        turnEnds: Schema.Array(Schema.Struct({ turnId: TurnId, endedAt: Timestamp })),
        questionKeys: Schema.Array(Schema.String),
        signalRevisions: Schema.Array(Revision),
      })
    ),
    /** Another page is still owed, including before the final Watch after release. */
    more: Schema.optionalKey(Schema.Literal(true)),
    /** After refusal, hold until another event on the recipient Session. */
    refusedAfterSequence: Schema.optionalKey(Revision),
  },
  /** The Navigator passed a question it would not answer up to the user. */
  QuestionEscalated: { ...graph, attemptId: AttemptId, questionId: Schema.String },
  /**
   * The Daemon checked a Loop's exit condition after `round` (ADR 0122). `met` is decided from
   * the reading; `after` is the Task whose acceptance completed the Round.
   */
  LoopChecked: {
    ...loop,
    reading: LoopReading,
    met: Schema.Boolean,
    after: Schema.NullOr(TaskId),
    /** What the reading is of; it is the Round's state when this was committed. */
    basis: LoopBasis,
    /** The command run that read it (LoopCheckStarted); null for a count, the checks, or no run. */
    runId: Schema.NullOr(Schema.String),
  },
  /**
   * The Daemon is about to run a command check for `round`: recorded before anything is spawned,
   * so `run.process` is null. `replaces` names the Round's earlier run it settled first, so one
   * Round never has two live runs.
   */
  LoopCheckStarted: { ...loop, run: LoopCheckRun, replaces: Schema.NullOr(Schema.String) },
  /** The run's process exists and is recorded; the command runs only after this is committed. */
  LoopCheckSpawned: { ...loop, runId: Schema.NonEmptyString, process: LoopCheckProcess },
  /** A run nothing read is over: a restart or the end of its Loop settled it (`outcome`). */
  LoopCheckSettled: { ...loop, runId: Schema.NonEmptyString, outcome: LoopCheckSettlement },
  /** Round `round` began: the Loop's children are ready for new Attempts. Round 1 is implicit. */
  LoopRoundStarted: loop,
  /** The exit condition held after `round`: the Loop is done. */
  LoopExited: loop,
  /**
   * The Loop stops for the Lead after `round`: it was the cap and the condition did not hold
   * (`cap`), or the Daemon could not run the check (`check`).
   */
  LoopStopped: { ...loop, cause: LoopStop },
  LoopCapRaised: { ...graph, taskId: TaskId, cap: RoundNumber, at: Timestamp, ...loopActor },
  /**
   * The Loop's count condition became the stricter `until` during `round` (ENG-1255): every later
   * check reads it, and a reading taken before stands.
   */
  LoopTightened: { ...loop, until: ExitCondition, ...loopActor },
  /** A Loop stopped on its check runs again: the Daemon checks `round` once more. */
  LoopRecheckRequested: { ...loop, ...loopActor },
  /** Ended early: no new Round starts, and running Attempts finish. */
  LoopEnded: { ...loop, reason: optionalNullable(Schema.String), ...loopActor },
  /** The Lead handed a stopped Loop up to the user. */
  LoopHandedUp: { ...loop, reason: optionalNullable(Schema.String) },
  /** Journal the single automatic Continue; replay consumes its durable marker. */
  AttemptRecoveryContinued: {
    ...attempt,
    turnId: TurnId,
    interruptionId: Schema.String,
    cause: Schema.Literal("recover"),
  },
};

export const ConstellationEvent = Schema.TaggedUnion(constellationEventFields);

export type ConstellationEvent = typeof ConstellationEvent.Type;

export const resourceEventFields = {
  ResourceDeclared: { resource: HostResource },
  ResourceRemoved: { hostId: HostId, resource: Schema.String },
  ResourceLeaseCanceled: {
    hostId: HostId,
    resource: Schema.String,
    requestId: Schema.String,
    reason: Schema.String,
  },
  ResourceLeaseQueued: {
    hostId: HostId,
    resource: Schema.String,
    requestId: Schema.String,
    sessionId: optionalNullable(SessionId),
    processId: Schema.optionalKey(Schema.Int),
    processIdentity: Schema.optionalKey(Schema.String),
    command: Schema.optionalKey(Schema.Array(Schema.String)),
    attemptId: optionalNullable(AttemptId),
  },
  ResourceLeased: { lease: ResourceLease },
  ResourceReleased: {
    hostId: HostId,
    leaseId: Schema.String,
    resource: Schema.String,
    reason: Schema.String,
  },
};

export const ResourceEvent = Schema.TaggedUnion(resourceEventFields);

export type ResourceEvent = typeof ResourceEvent.Type;

/** Durable remote requests retain their id when the Desktop App retries delivery. */
export class ConstellationOutboxEntry extends Schema.Class<ConstellationOutboxEntry>(
  "ConstellationOutboxEntry"
)({
  id: Schema.NonEmptyString,
  constellationId: ConstellationId,
  ownerHostId: HostId,
  workerHostId: HostId,
  sessionId: SessionId,
  attemptId: AttemptId,
  command: Schema.Union([
    ConstellationCommand.cases.WorkerBlock,
    ConstellationCommand.cases.WorkerClaim,
    ConstellationCommand.cases.WorkerAsk,
    ConstellationCommand.cases.WorkerProgress,
    ConstellationCommand.cases.WorkerPropose,
    ConstellationCommand.cases.WorkerMessage,
  ]),
}) {}
