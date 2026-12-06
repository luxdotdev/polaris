import {
  type Attempt,
  AttemptId,
  AttemptState,
  CheckReceipt,
  type ConstellationResult,
  EvidenceTier,
  Inspection,
  Revision,
  SessionId,
  TaskId,
  TaskState,
} from "@polaris/protocol";
import { Match, Schema } from "effect";

/** A Claim as a Lead reviews it: what to merge and what the worker says it checked. */
export const StatusClaim = Schema.Struct({
  /** The exact commit an Accept must name. */
  head: Schema.String,
  branch: Schema.String,
  commits: Schema.Array(Schema.String),
  /** The worker's receipts; Accept already counts them, so never send them back. */
  checks: Schema.Array(CheckReceipt),
  notDone: Schema.Array(Schema.String),
  followups: Schema.Array(Schema.String),
  /** The Attempt revision this Claim made; a review at or after it saw this Claim. */
  claimRevision: Schema.NullOr(Revision),
  /** The head this Claim replaced on the same Attempt; null for a first Claim. */
  previousHead: Schema.NullOr(Schema.String),
  summary: Schema.String,
});

/** The Inspection of the Attempt's current or last Claim (ADR 0119). */
export const StatusInspection = Schema.Struct({
  state: Inspection.fields.state,
  /** `approve` or `send_back` once the Inspector decided; null while pending or with no verdict. */
  verdict: Schema.NullOr(Schema.Literals(["approve", "send_back"])),
  head: Schema.String,
  reason: Schema.NullOr(Schema.String),
  /** Why an Accept the Inspector was granted went to the Lead instead. */
  mergeRefusal: Schema.NullOr(Schema.String),
});

/** A Task's latest Attempt. */
export const StatusAttempt = Schema.Struct({
  id: AttemptId,
  /** The revision `review` requires. */
  revision: Revision,
  state: AttemptState,
  sessionId: SessionId,
  branch: Schema.String,
  base: Schema.String,
  /** How it started: Initial, SentBack, MergeConflict, Recover, Followup or Superseded. */
  cause: Schema.String,
  /** The Attempt it follows (a send-back, recovery or follow-up); null for an Initial one. */
  follows: Schema.NullOr(AttemptId),
  claim: Schema.NullOr(StatusClaim),
  inspection: Schema.NullOr(StatusInspection),
  /** Set once accepted: the merged head and its evidence tier. */
  mergedHead: Schema.NullOr(Schema.String),
  evidence: Schema.NullOr(EvidenceTier),
  /** Set when sent back: by whom and the verbatim feedback. */
  sentBack: Schema.NullOr(
    Schema.Struct({
      by: Schema.NullOr(Schema.Literals(["user", "lead", "inspector"])),
      reason: Schema.NullOr(Schema.String),
    })
  ),
});

/** One shown Task as `status` with `json: true` lists it under `tasks` (ENG-1092). */
export const StatusTask = Schema.Struct({
  id: TaskId,
  title: Schema.String,
  kind: Schema.Literals(["task", "gate"]),
  /** Present on the final Task: accepting it completes the Constellation (ENG-1226). */
  final: Schema.optionalKey(Schema.Literal(true)),
  state: TaskState,
  /** The revision `plan` edit and cancel require. */
  revision: Revision,
  blockedBy: Schema.Array(TaskId),
  attempt: Schema.NullOr(StatusAttempt),
});

export type StatusTask = typeof StatusTask.Type;

export const StatusTasks = Schema.Array(StatusTask);

const verdict = (state: Inspection["state"]) =>
  Match.value(state).pipe(
    Match.whenOr("approved", "accepted", () => "approve" as const),
    Match.when("sent_back", () => "send_back" as const),
    Match.orElse(() => null)
  );

const statusInspection = (inspection: Inspection) => ({
  state: inspection.state,
  verdict: verdict(inspection.state),
  head: inspection.head,
  reason: inspection.reason,
  mergeRefusal: inspection.mergeRefusal ?? null,
});

const statusAttempt = (attempt: Attempt): typeof StatusAttempt.Type => ({
  id: attempt.id,
  revision: attempt.revision,
  state: attempt.state,
  sessionId: attempt.sessionId,
  branch: attempt.branch,
  base: attempt.base,
  cause: attempt.cause._tag,
  follows: "ref" in attempt.cause ? attempt.cause.ref : null,
  claim:
    attempt.claim == null
      ? null
      : {
          head: attempt.claim.head,
          branch: attempt.claim.branch,
          commits: attempt.claim.commits,
          checks: attempt.claim.receipts,
          notDone: attempt.claim.notDone,
          followups: attempt.claim.followups,
          claimRevision: attempt.claimRevision ?? null,
          previousHead: attempt.previousClaimHead ?? null,
          summary: attempt.claim.summary,
        },
  inspection: attempt.inspection == null ? null : statusInspection(attempt.inspection),
  mergedHead: attempt.mergedHead ?? null,
  evidence: attempt.evidence ?? null,
  sentBack:
    attempt.state === "rejected"
      ? { by: attempt.rejectedBy ?? null, reason: attempt.rejectionReason ?? null }
      : null,
});

/** Each shown Task with its latest Attempt, in the graph's order; empty without the graph. */
export const statusTasks = (result: ConstellationResult): ReadonlyArray<StatusTask> => {
  const graph = result.constellation;

  if (graph === null) return [];

  return graph.tasks.map((task) => {
    const projection = result.projections.find((p) => p.taskId === task.id);
    const attempt = graph.attempts.findLast((a) => a.taskId === task.id);

    const row = {
      id: task.id,
      title: task.title,
      kind: task.kind,
      state: projection?.state ?? "waiting",
      revision: task.revision,
      blockedBy: projection?.blockedBy ?? [],
      attempt: attempt === undefined ? null : statusAttempt(attempt),
    };

    return task.final ? { ...row, final: true as const } : row;
  });
};

/** The encoded `tasks` array of status JSON. */
export const encodeStatusTasks = (result: ConstellationResult) =>
  Schema.encodeSync(StatusTasks)(statusTasks(result));
