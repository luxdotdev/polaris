import { Schema } from "effect";
import { HostId, SessionId, Timestamp, WorkspaceId } from "../ids.ts";
import { optionalArray, optionalNullable } from "../models.ts";
import { InspectionVerdict } from "./logbook.ts";
import {
  AttemptId,
  Claim,
  ConstellationId,
  ConstellationQuestion,
  QuestionDraft,
  ConstellationSettings,
  ExitCondition,
  HarnessSelection,
  HostResource,
  Revision,
  RoundNumber,
  TaskDefinition,
  TaskId,
  TaskPatch,
} from "./domain.ts";
import { CheckReceipt } from "./receipts.ts";

/**
 * A worker's declared wait on its own background work (the `wait` tool, ENG-742): it holds
 * off nudges and stall audits until `until`, or until its next Turn or Claim.
 */
export const AttemptWaiting = Schema.Struct({
  on: Schema.NonEmptyString,
  until: Timestamp,
});

export type AttemptWaiting = typeof AttemptWaiting.Type;

export const PlanOperation = Schema.TaggedUnion({
  Add: { task: TaskDefinition },
  Edit: { taskId: TaskId, revision: Revision, task: TaskPatch },
  Cancel: { taskId: TaskId, revision: Revision },
});

export type PlanOperation = typeof PlanOperation.Type;

export const WorkerPlacement = Schema.TaggedUnion({
  New: {
    hostId: HostId,
    selection: optionalNullable(HarnessSelection),
    base: optionalNullable(Schema.String),
    worktree: optionalNullable(Schema.String),
    branch: optionalNullable(Schema.String),
  },
  Existing: { sessionId: SessionId },
});

export type WorkerPlacement = typeof WorkerPlacement.Type;

export const MessageTarget = Schema.TaggedUnion({
  Lead: {},
  Navigator: {},
  Worker: { attemptId: AttemptId },
  All: {},
});

export type MessageTarget = typeof MessageTarget.Type;

/**
 * What a held operator message waits for (ENG-1145): the Task's next Attempt after a settled one.
 * A hold for an idle worker's next Turn (ENG-1156) is another case here.
 */
export const MessageHold = Schema.TaggedUnion({
  NextAttempt: { taskId: TaskId, after: AttemptId },
});

export type MessageHold = typeof MessageHold.Type;

/** What a held message was routed to, with its recipient Session: an Attempt, or a Turn later. */
export const MessageRoute = Schema.TaggedUnion({
  Attempt: { attemptId: AttemptId },
});

export type MessageRoute = typeof MessageRoute.Type;

export const MessageAuthority = Schema.Literals([
  "conversation",
  "recommend_and_return",
  "may_decide_and_continue",
]);

export type MessageAuthority = typeof MessageAuthority.Type;

export const ReviewAction = Schema.TaggedUnion({
  Approve: {},
  HandUp: { reason: optionalNullable(Schema.String) },
  Accept: { mergedHead: Schema.NonEmptyString, receipts: Schema.Array(CheckReceipt) },
  SendBack: {
    reason: Schema.NonEmptyString,
    worker: WorkerPlacement,
    mergeConflictBase: optionalNullable(Schema.String),
  },
  Stop: { reason: Schema.NonEmptyString },
});

export type ReviewAction = typeof ReviewAction.Type;

export const AnswerAction = Schema.TaggedUnion({
  Proposal: { proposalId: Schema.NonEmptyString, accept: Schema.Boolean, reason: Schema.String },
  Question: { attemptId: AttemptId, questionId: Schema.NonEmptyString, text: Schema.String },
});

export type AnswerAction = typeof AnswerAction.Type;

export const SetConstellationStateAction = Schema.TaggedUnion({
  Pause: {},
  Resume: {},
  Complete: {},
  Archive: {},
  HandOver: {
    summary: Schema.String.annotate({
      description: "What the new Lead should know: state, open decisions, next steps.",
    }),
    interrupt: Schema.Boolean.annotate({
      description: "true stops the current Lead's Turn in flight now; false waits for it to end.",
    }),
    selection: optionalNullable(HarnessSelection),
  },
});

export type SetConstellationStateAction = typeof SetConstellationStateAction.Type;

/**
 * What the Lead or the user does to a Loop (ADR 0122). `End` starts no new Round and lets
 * running Attempts finish; `RaiseCap` restarts a Loop stopped at its cap; `Recheck` has the
 * Daemon run a check it could not run; `HandUp` is the Lead's alone. `Tighten` replaces a count
 * condition with a stricter one for the Rounds still to run, never a looser one (ENG-1255).
 */
export const LoopAction = Schema.TaggedUnion({
  End: { reason: optionalNullable(Schema.String) },
  RaiseCap: { cap: RoundNumber },
  Tighten: { until: ExitCondition },
  Recheck: {},
  HandUp: { reason: optionalNullable(Schema.String) },
});

export type LoopAction = typeof LoopAction.Type;

/** Role is derived from the authenticated session binding, never from command input. */
export const ConstellationCommand = Schema.TaggedUnion({
  Plan: {
    constellationId: ConstellationId,
    start: Schema.optionalKey(
      Schema.Struct({
        name: Schema.NonEmptyString,
        workspaceId: WorkspaceId,
        leadSessionId: SessionId,
        settings: Schema.optionalKey(ConstellationSettings),
        /** The new Lead's first Turn, when a Navigator starts the Constellation (ADR 0124). */
        brief: Schema.optionalKey(Schema.NonEmptyString),
      })
    ),
    operations: Schema.Array(PlanOperation),
    resources: optionalArray(HostResource),
  },
  Dispatch: {
    constellationId: ConstellationId,
    tasks: optionalArray(Schema.Struct({ taskId: TaskId, worker: WorkerPlacement })),
    defaultWorker: optionalNullable(WorkerPlacement),
  },
  Review: {
    constellationId: ConstellationId,
    attemptId: AttemptId,
    revision: Revision,
    action: ReviewAction,
  },
  Answer: { constellationId: ConstellationId, action: AnswerAction },
  LeadAsk: {
    constellationId: ConstellationId,
    text: Schema.NonEmptyString,
    blocking: Schema.Boolean,
  },
  /**
   * The Navigator passes a question addressed to the user up to the user (ADR 0124). The writer
   * is the binding: the attached Navigator. From then on only the user may answer it.
   */
  Escalate: {
    constellationId: ConstellationId,
    attemptId: AttemptId,
    questionId: Schema.NonEmptyString,
  },
  Message: {
    constellationId: ConstellationId,
    target: MessageTarget,
    text: Schema.NonEmptyString,
    authority: Schema.optionalKey(MessageAuthority),
    /** The current Lead amends one live Attempt at its next Turn boundary. */
    amend: Schema.optionalKey(Schema.Literal(true)),
  },
  SetState: { constellationId: ConstellationId, action: SetConstellationStateAction },
  /**
   * Move where later Accepts merge (ADR 0099): the lead branch, the Lead's checkout, or both.
   * A checkout alone takes the branch it is on. The Lead's or the user's.
   */
  Retarget: {
    constellationId: ConstellationId,
    branch: optionalNullable(Schema.NonEmptyString),
    checkout: optionalNullable(Schema.NonEmptyString),
  },
  WorkerBlock: {
    constellationId: ConstellationId,
    attemptId: AttemptId,
    on: Schema.Array(TaskId),
    reason: Schema.NonEmptyString,
  },
  WorkerClaim: { constellationId: ConstellationId, attemptId: AttemptId, claim: Claim },
  WorkerAsk: {
    constellationId: ConstellationId,
    attemptId: AttemptId,
    /** With an id, that id; a draft gets the next `q<n>` its Attempt hasn't used. */
    question: Schema.Union([ConstellationQuestion, QuestionDraft]),
  },
  WorkerProgress: {
    constellationId: ConstellationId,
    attemptId: AttemptId,
    note: Schema.String,
    completed: optionalNullable(Revision),
    total: optionalNullable(Revision),
    waiting: optionalNullable(AttemptWaiting),
  },
  WorkerPropose: { constellationId: ConstellationId, attemptId: AttemptId, task: TaskDefinition },
  WorkerMessage: {
    constellationId: ConstellationId,
    attemptId: AttemptId,
    to: TaskId,
    text: Schema.NonEmptyString,
  },
  /**
   * Write a note on a Task's Logbook. The writer is the binding: the user, the Lead, or the
   * session holding the Task's current Attempt; any other is refused.
   */
  Note: { constellationId: ConstellationId, taskId: TaskId, text: Schema.NonEmptyString },
  /** End a Loop, raise its Round cap, or hand a capped Loop up to the user. */
  Loop: { constellationId: ConstellationId, taskId: TaskId, action: LoopAction },
  /**
   * An Inspector's verdict on the Claim it was started for. The writer is the binding: the
   * Inspection's own session. A verdict naming a superseded Inspection is refused.
   */
  Inspect: {
    constellationId: ConstellationId,
    attemptId: AttemptId,
    inspectionId: Schema.NonEmptyString,
    verdict: InspectionVerdict,
    reason: Schema.String,
  },
});

export type ConstellationCommand = typeof ConstellationCommand.Type;
