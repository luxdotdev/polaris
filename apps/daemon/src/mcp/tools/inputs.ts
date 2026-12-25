import { AnswerAction, CheckReceipt, ReviewAction, WorkerPlacement } from "@polaris/protocol";
import { Schema } from "effect";
import { ReportedReceipt, VerifiedReceipt } from "./claimInput.ts";

/** `{ session }` comes first: a `.make` of it must not match the all-optional new-worker shape. */
export const FriendlyWorker = Schema.Union([
  Schema.Struct({ session: Schema.NonEmptyString }),
  Schema.Struct({
    host: Schema.optionalKey(
      Schema.NonEmptyString.annotate({ description: "local (this Host), the default." })
    ),
    selection: WorkerPlacement.cases.New.fields.selection,
    base: WorkerPlacement.cases.New.fields.base,
    worktree: WorkerPlacement.cases.New.fields.worktree,
    branch: WorkerPlacement.cases.New.fields.branch,
  }),
]);

const R = ReviewAction.cases;

const A = AnswerAction.cases;

const V = CheckReceipt.cases.Verified.fields;

/** An Accept's extra receipt: flat, as `claim` takes it, or the tagged protocol shape. */
const AcceptReceipt = Schema.Union([
  VerifiedReceipt,
  ReportedReceipt,
  // Without `command` and `ranBy`, which Polaris fills in.
  Schema.TaggedStruct("Verified", { label: V.label, item: V.item }),
  CheckReceipt.cases.Reported,
]);

export const FriendlyReview = Schema.TaggedUnion({
  Accept: {
    mergedHead: Schema.optionalKey(
      R.Accept.fields.mergedHead.annotate({
        description:
          "Omit to accept the claimed head. When given, it must be that head (or a prefix of it).",
      })
    ),
    receipts: Schema.optionalKey(
      Schema.Array(AcceptReceipt).annotate({
        description:
          "Extra receipts from your own checks, or commands this Attempt's worker ran; the Claim's are already counted. Yours are verified when they ran in the Attempt's worktree on the claimed code, or in the merge target on the merged code; others are recorded as reported. Each is { label, hostId, sessionId, turnId, itemId } or { label, text }.",
      })
    ),
  },
  SendBack: {
    ...R.SendBack.fields,
    reason: Schema.optionalKey(
      R.SendBack.fields.reason.annotate({
        description: "What the worker must change. Required; feedback is accepted as its alias.",
      })
    ),
    feedback: Schema.optionalKey(
      R.SendBack.fields.reason.annotate({ description: "Alias of reason." })
    ),
    worker: Schema.optionalKey(
      FriendlyWorker.annotate({
        description:
          "Omit to send it back to the same worker session. { session } names another; { host?, selection? } starts a new worker.",
      })
    ),
  },
  Stop: R.Stop.fields,
  HandUp: R.HandUp.fields,
});

export const FriendlyAnswer = Schema.TaggedUnion({
  Proposal: {
    proposalId: A.Proposal.fields.proposalId,
    accept: A.Proposal.fields.accept,
    reason: Schema.optionalKey(
      A.Proposal.fields.reason.annotate({
        description: "Why; optional, and shown to the worker who proposed it.",
      })
    ),
  },
  Question: {
    task: Schema.NonEmptyString,
    questionId: A.Question.fields.questionId,
    text: A.Question.fields.text,
  },
});
