import { frameInline } from "./delivery/framing.ts";
import {
  Attempt,
  AttemptCause,
  CheckReceipt,
  Claim,
  type Constellation,
  ConstellationEvent,
  NotificationItem,
  type TaskId,
} from "@polaris/protocol";
import { Match, Option, Predicate, Struct } from "effect";
import type {
  ConstellationBinding,
  GraphCommand,
  RecordedCheck,
} from "../engine/constellation.inputs.ts";
import { questionKey } from "../store/constellation.ts";
import { attemptData } from "./data.ts";
import { finalOpen, finalTask, refuseFinalWaiting } from "./final.ts";
import { foreignReceipt, namedReceipts, receiptBelongsTo, sameCommand } from "./claimDraft.ts";
import { judgedReceipts } from "./receipts/code.ts";
import { finding, GraphDecision } from "./decision.ts";
import { ask } from "./messages.ts";
import { acceptanceLoop, dispatchLoop, enclosingLoop, loopOf } from "./loop/model.ts";
import { routeHeld } from "./heldMessages.ts";
import { isParent } from "./parents.ts";
import { validateQuestionId } from "./plan.ts";
import { activeAttempt, latestAttempt, projectTask } from "./projections.ts";
import { sendBackPauseRefusal, userPauseRefusal } from "./userPause.ts";
import { claimed, endInspection } from "./inspection/decide.ts";
import {
  dispatchable,
  expandPaired,
  pairedOf,
  sharedPlacements,
  sharedWorktree,
  validateSweepDispatch,
} from "./sweeps/index.ts";

/** What the Attempt checks need: the folded record and somewhere to put findings. */
type Checks = Pick<GraphDecision, "record" | "reject">;

export const currentAttempt = (
  d: Checks,
  id: Attempt["id"],
  revision?: number,
  stateCode = "E-SETTLED"
) => {
  const attempt = d.record.graph.attempts.find((a) => a.id === id);

  if (attempt === undefined)
    d.reject(
      "E-ATTEMPT-UNKNOWN",
      `Attempt ${id} does not exist`,
      "Read status for the current Attempt ids."
    );
  else if (latestAttempt(d.record.graph, attempt.taskId)?.id !== id || !activeAttempt(attempt))
    d.reject(
      stateCode,
      attempt.state === "rejected"
        ? `Attempt ${id} was sent back and is no longer current`
        : `Attempt ${id} is ${attempt.state} and is not mutable`,
      stateCode === "E-CLAIM-STATE" && attempt.state === "rejected"
        ? "This Attempt was sent back. The new Attempt starts after this Turn ends; use its tools when it begins."
        : "Act on the latest active Attempt shown in status."
    );
  else if (revision !== undefined && revision !== attempt.revision)
    d.reject(
      "E-REVISION",
      `Attempt ${id} is at revision ${attempt.revision}`,
      "Read status and retry with the current Attempt revision."
    );
  else return attempt;

  return undefined;
};

const validateDraft = (d: GraphDecision, draft: Attempt) => {
  const previous = latestAttempt(d.record.graph, draft.taskId);

  if (
    d.record.graph.attempts.some((a) => a.id === draft.id) ||
    d.record.graph.tasks.some((t) => String(t.id) === String(draft.id))
  )
    d.reject(
      "E-ATTEMPT-ID",
      `Attempt id ${draft.id} already exists`,
      "Allocate a fresh Attempt id."
    );

  if (
    draft.state !== "working" ||
    draft.revision !== 0 ||
    draft.claim !== null ||
    draft.claimRevision !== null ||
    (draft.claimConstellationRevision ?? null) !== null ||
    draft.previousClaimHead !== null ||
    draft.endedAt !== null ||
    draft.mergedHead !== null ||
    draft.evidence !== null ||
    draft.receipts.length > 0 ||
    draft.approvedByUserAt !== null ||
    draft.handedUpAt !== null ||
    draft.handedUpReason !== null ||
    draft.nudgedAt !== null ||
    draft.blockedOn.length > 0 ||
    draft.blockedReason !== null ||
    draft.blockedAt !== null
  )
    d.reject(
      "E-ATTEMPT-DRAFT",
      `Attempt ${draft.id} must start working without an outcome`,
      "Prepare a fresh Attempt at revision zero."
    );

  if (
    d.record.graph.attempts.some((a) => a.sessionId === draft.sessionId && activeAttempt(a)) ||
    d.ctx.occupiedSessions.has(draft.sessionId)
  )
    d.reject(
      "E-SESSION-ACTIVE",
      `Session ${draft.sessionId} already carries an active Attempt`,
      "Use an idle session without an active Attempt."
    );

  if (
    previous === undefined
      ? !Predicate.isTagged(draft.cause, "Initial")
      : !("ref" in draft.cause) || draft.cause.ref !== previous.id
  )
    d.reject(
      "E-CAUSE",
      `Attempt ${draft.id} must reference the previous Attempt on its Task`,
      "Use Initial only for the first Attempt and link subsequent causes backward."
    );
};

export const startAttempt = (d: GraphDecision, taskId: TaskId, cause?: Attempt["cause"]) => {
  const prepared = d.ctx.attempts.find((a) => a.taskId === taskId);

  if (prepared === undefined) {
    d.reject(
      "E-PLACEMENT",
      `Task ${taskId} has no prepared worker`,
      "Prepare a worker placement before dispatch."
    );

    return;
  }

  const previous = latestAttempt(d.record.graph, taskId);

  const superseded =
    previous !== undefined && d.record.handoverStopped.has(previous.id)
      ? AttemptCause.cases.Superseded.make({ ref: previous.id })
      : prepared.cause;

  const dispatchedInLoop = dispatchLoop(d.record.graph, taskId);

  const draft = new Attempt({
    ...attemptData(prepared),
    cause: cause ?? superseded,
    round: dispatchedInLoop?.round ?? null,
    dispatchedInLoop,
    startedAt: d.ctx.now,
  });

  const task = d.record.graph.tasks.find((t) => t.id === taskId);

  if (task?.kind === "gate" && draft.sessionId !== d.record.graph.leadSessionId)
    d.reject(
      "E-GATE-WORKER",
      `Gate ${taskId} must use the Lead's session`,
      "Place the Gate Attempt on the current Lead."
    );
  validateDraft(d, draft);

  const shared = sharedWorktree(d.record, draft, d.ctx.attempts);

  if (shared !== null) d.reject(shared.code, shared.message, shared.fix);

  if (d.findings.length > 0) return;
  const binding = d.ctx.binding;

  const author =
    binding.kind === "user"
      ? { by: "user" as const }
      : binding.sessionId === d.record.graph.leadSessionId
        ? { by: "lead" as const }
        : {};

  d.emit(
    ConstellationEvent.cases.AttemptStarted.make({
      ...author,
      ...d.fields(),
      attempt: draft,
      actor: d.actor(),
    })
  );
  routeHeld(d, draft);
};

export const dispatch = (d: GraphDecision, command: GraphCommand<"Dispatch">) => {
  const named = command.tasks.length > 0;

  const ids = named
    ? expandPaired(d.record, command.tasks).map((t) => t.taskId)
    : d.record.graph.tasks
        .filter(
          (task) =>
            !isParent(d.record.graph, task.id) && projectTask(d.record, task).state === "ready"
        )
        .map((t) => t.id);

  const seen = new Set<TaskId>();

  validateSweepDispatch(d, ids);

  for (const shared of sharedPlacements(d.record, command.tasks))
    d.reject(shared.code, shared.message, shared.fix);

  for (const id of ids) {
    const task = d.record.graph.tasks.find((t) => t.id === id);

    if (seen.has(id))
      d.reject("E-DISPATCH-DUPLICATE", `Task ${id} is dispatched twice`, "Name each Task once.");
    seen.add(id);

    if (task === undefined)
      d.reject(
        "E-TASK-UNKNOWN",
        `Task ${id} does not exist`,
        "Read status for the current Task ids."
      );
    else if (pairedOf(task) !== null)
      d.reject(
        "E-NOT-READY",
        `None of ${id}'s paired Sweeps workers is ready`,
        "Accept its dependencies and settle its workers' active Attempts first."
      );
    else if (isParent(d.record.graph, id))
      d.reject(
        "E-PARENT-DISPATCH",
        `Task ${id} is a parent container`,
        "Dispatch its ready children instead."
      );
    else if (task.final && finalOpen(d.record.graph, task).length > 0)
      refuseFinalWaiting(d, task, "dispatched");
    else if (!dispatchable(d.record, task, named))
      d.reject(
        "E-NOT-READY",
        `Task ${id} is not ready`,
        "Accept its dependencies and settle its active Attempt first."
      );

    if (d.findings.length === 0) startAttempt(d, id);
  }
};

/**
 * Resolve every verified receipt against a command execution the Harness recorded; a forged
 * reference rejects acceptance. A `ToolCall` never verifies: its output is the tool's own (ENG-344).
 */
export const evidence = (
  d: {
    readonly ctx: Pick<GraphDecision["ctx"], "recordedChecks">;
    readonly reject: GraphDecision["reject"];
  },
  receipts: ReadonlyArray<CheckReceipt>,
  /** The same receipts as they are recorded: a pass counts only where it stayed Verified. */
  recorded: ReadonlyArray<CheckReceipt>,
  /** Given, a failed check is collected here instead of refusing: a Loop reads it (ADR 0122). */
  failed?: Array<string>
) => {
  let verified = false;

  for (const [index, receipt] of receipts.entries())
    CheckReceipt.match(receipt, {
      Reported: ({ label, exitCode }) => {
        if (exitCode !== null && exitCode !== 0) failed?.push(label);
      },
      Verified: ({ item: ref, label }) => {
        const item = d.ctx.recordedChecks.find((check) => sameCommand(check.reference, ref))?.item;

        const command =
          Predicate.isTagged(item, "CommandExecution") &&
          item.origin !== "user" &&
          item.status === "completed" &&
          item.command !== "" &&
          item.exitCode !== null
            ? Option.some({ command: item.command, exitCode: item.exitCode })
            : Option.none();

        if (Option.isNone(command))
          d.reject(
            "E-RECEIPT-UNKNOWN",
            `Receipt ${ref.itemId} is not a command execution the Harness recorded as completed with an exit code`,
            "Reference a Daemon-recorded command item, or use a reported receipt."
          );
        else if (command.value.exitCode !== 0 && failed !== undefined) failed.push(label);
        else if (command.value.exitCode !== 0)
          d.reject(
            "E-RECEIPT-FAILED",
            `Receipt ${ref.itemId} exited ${command.value.exitCode}`,
            "Run the check successfully and reference its completed item."
          );
        else if (CheckReceipt.guards.Verified(recorded[index]!)) verified = true;
      },
    });

  if (verified) return "verified" as const;

  return receipts.length > 0 ? ("reported" as const) : ("asserted" as const);
};

const reviewMetadata = (
  d: GraphDecision,
  command: GraphCommand<"Review">,
  attempt: Attempt
): boolean => {
  const fields = () => ({
    ...d.fields(),
    attemptId: attempt.id,
    attemptRevision: attempt.revision + 1,
  });

  if (Predicate.isTagged(command.action, "Approve")) {
    if (d.ctx.binding.kind !== "user")
      d.reject(
        "E-AUTHORITY",
        "Only the user can approve a Claim",
        "Ask the user to approve in Review."
      );
    else if (attempt.approvedByUserAt === null) {
      d.emit(
        ConstellationEvent.cases.ClaimApproved.make({
          ...fields(),
          by: "user",
          at: d.ctx.now,
          actor: d.actor(),
        })
      );
      d.notify(NotificationItem.cases.Approved.make({ attemptId: attempt.id }));
    }

    return true;
  }

  if (Predicate.isTagged(command.action, "HandUp")) {
    if (
      d.ctx.binding.kind !== "session" ||
      d.ctx.binding.sessionId !== d.record.graph.leadSessionId
    )
      d.reject(
        "E-AUTHORITY",
        "Only the current Lead can hand up a Claim",
        "Only the Lead hands up a Claim; ask the Lead to."
      );
    else if (attempt.handedUpAt === null)
      d.emit(
        ConstellationEvent.cases.ClaimHandedUp.make({
          ...fields(),
          reason: command.action.reason,
          at: d.ctx.now,
        })
      );

    return true;
  }

  return false;
};

/** A review at the Claim's revision or later saw that Claim; later bumps leave it alone. */
const seesClaim = (attempt: Attempt, revision: number) =>
  revision === attempt.revision ||
  (attempt.state === "review" &&
    attempt.claimRevision !== null &&
    revision >= attempt.claimRevision &&
    revision <= attempt.revision);

/**
 * A revision past the Attempt's own is the Constellation revision a tool result reported: it saw
 * the current Claim when it is at or after the revision that recorded that Claim.
 */
const sawClaimInGraph = (graph: Constellation, attempt: Attempt, revision: number) => {
  const recorded = attempt.claimConstellationRevision ?? null;

  return (
    attempt.state === "review" &&
    recorded !== null &&
    revision > attempt.revision &&
    revision >= recorded &&
    revision <= graph.revision
  );
};

/** A Constellation revision from before the current Claim was recorded. */
const beforeClaimInGraph = (attempt: Attempt, revision: number) =>
  revision > attempt.revision && revision < (attempt.claimConstellationRevision ?? 0);

const staleReviewFix = (attempt: Attempt, revision: number) => {
  const review = `Review the Claim at ${attempt.claim?.head}, then retry with revision ${attempt.revision}.`;

  if ((attempt.previousClaimHead ?? null) !== null)
    return `Its head moved from ${attempt.previousClaimHead}. ${review}`;

  return beforeClaimInGraph(attempt, revision)
    ? `Constellation revision ${revision} is from before this Claim (recorded at ${attempt.claimConstellationRevision}). ${review}`
    : review;
};

/** The Attempt a review acts on, when it is current and the reviewer saw its latest Claim. */
export const reviewedAttempt = (d: Checks, command: GraphCommand<"Review">) => {
  const attempt = currentAttempt(d, command.attemptId);

  if (
    attempt === undefined ||
    seesClaim(attempt, command.revision) ||
    sawClaimInGraph(d.record.graph, attempt, command.revision)
  )
    return attempt;

  if (
    attempt.state === "review" &&
    attempt.claimRevision !== null &&
    (command.revision < attempt.claimRevision || beforeClaimInGraph(attempt, command.revision))
  )
    d.reject(
      "E-REVISION",
      `Attempt ${attempt.id}'s Claim changed at revision ${attempt.claimRevision}; it now claims ${attempt.claim?.head}`,
      staleReviewFix(attempt, command.revision)
    );
  else
    d.reject(
      "E-REVISION",
      `Attempt ${attempt.id} is at revision ${attempt.revision}`,
      "Read status and retry with the current Attempt revision."
    );

  return undefined;
};

/** Whether an Accept would be decided on its Attempt and head: checked before the Daemon merges. */
export const acceptFindings = (
  record: GraphDecision["record"],
  command: GraphCommand<"Review">,
  binding: ConstellationBinding
) => {
  const findings: Array<ReturnType<typeof finding>> = [];

  const checks: Checks = {
    record,
    reject: (code, message, fix) => void findings.push(finding(code, message, fix)),
  };

  const attempt = reviewedAttempt(checks, command);

  if (attempt !== undefined && Predicate.isTagged(command.action, "Accept"))
    acceptable(checks, attempt, command.action, binding);

  return findings;
};

type AcceptAction = Extract<GraphCommand<"Review">["action"], { readonly _tag: "Accept" }>;

/** An Accept may add the worker's commands or the Lead's own, never another session's (V-103). */
const refuseUnrelated = (d: Checks, attempt: Attempt, receipts: ReadonlyArray<CheckReceipt>) => {
  const { hostId, leadSessionId } = d.record.graph;

  for (const { item } of receipts.filter(CheckReceipt.guards.Verified))
    if (
      !receiptBelongsTo(item, attempt) &&
      !receiptBelongsTo(item, { hostId, sessionId: leadSessionId })
    )
      d.reject(
        "E-RECEIPT-UNKNOWN",
        `Receipt ${frameInline(item.itemId)} is another session's command, not a check of this Claim`,
        "Cite a command you or this Attempt's worker ran, or report it as { label, text }."
      );
};

/** Accepting the final Task completes the Constellation, which would end the user's pause (V-520). */
export const finalAcceptRefusal = (
  graph: Constellation,
  taskId: TaskId,
  binding: ConstellationBinding
) => (finalTask(graph.tasks)?.id === taskId ? userPauseRefusal(graph, binding) : null);

const acceptable = (
  d: Checks,
  attempt: Attempt,
  { mergedHead, receipts }: AcceptAction,
  binding: ConstellationBinding
) => {
  refuseUnrelated(d, attempt, receipts);

  if (attempt.state !== "review" || attempt.claim === null)
    d.reject(
      "E-REVIEW",
      `Attempt ${attempt.id} has no Claim to review`,
      "Wait for a Claim or stop the Attempt."
    );
  else if (mergedHead !== attempt.claim.head)
    d.reject(
      "E-MERGED-HEAD",
      `Merged head ${mergedHead} differs from claimed head ${attempt.claim.head}`,
      `Omit mergedHead to accept the claimed head ${attempt.claim.head}; the Daemon merges it.`
    );
  else {
    const task = d.record.graph.tasks.find((t) => t.id === attempt.taskId);

    if (task !== undefined) refuseFinalWaiting(d, task, "accepted");
    const paused = finalAcceptRefusal(d.record.graph, attempt.taskId, binding);

    if (paused !== null) d.reject(paused.code, paused.message, paused.fix);
  }
};

/** Inside a Loop that exits on its Round's checks, a Claim's failed check is its finding. */
const readsChecks = (graph: Constellation, attempt: Attempt) => {
  const holder = enclosingLoop(graph.tasks, attempt.taskId);
  const loop = holder === undefined ? undefined : loopOf(graph, holder.id);

  return loop?.status === "running" && Predicate.isTagged(loop.until, "Checks");
};

/**
 * A Claim's receipts as an Accept reads them, for the Lead's review and an Inspector's verdict
 * alike: the evidence tier, the failed checks a checks Loop reads, and why it would be refused.
 */
export const weighReceipts = (
  graph: Constellation,
  attempt: Attempt,
  recordedChecks: ReadonlyArray<RecordedCheck>,
  receipts: ReadonlyArray<CheckReceipt>
) => {
  const failed: Array<string> | undefined = readsChecks(graph, attempt) ? [] : undefined;
  const refusals: Array<{ code: string; message: string; fix: string }> = [];

  const recorded = namedReceipts(receipts, recordedChecks, attempt, judgedReceipts(attempt));

  const tier = evidence(
    {
      ctx: { recordedChecks },
      reject: (code, message, fix) => void refusals.push({ code, message, fix }),
    },
    receipts,
    recorded,
    failed
  );

  return { tier, failedChecks: failed ?? [], refusals, receipts: recorded };
};

/** The Accept event's evidence fields; `failedChecks` only when a check failed. */
export const acceptedEvidence = (weighed: ReturnType<typeof weighReceipts>) =>
  weighed.failedChecks.length === 0
    ? { evidence: weighed.tier }
    : { evidence: weighed.tier, failedChecks: weighed.failedChecks };

const accept = (d: GraphDecision, attempt: Attempt, action: AcceptAction) => {
  acceptable(d, attempt, action, d.ctx.binding);
  const receipts = [...(attempt.claim?.receipts ?? []), ...action.receipts];
  const weighed = weighReceipts(d.record.graph, attempt, d.ctx.recordedChecks, receipts);

  for (const refusal of weighed.refusals) d.reject(refusal.code, refusal.message, refusal.fix);

  if (d.findings.length > 0) return;

  d.emit(
    ConstellationEvent.cases.AttemptAccepted.make({
      ...d.fields(),
      attemptId: attempt.id,
      attemptRevision: attempt.revision + 1,
      by: d.ctx.binding.kind === "user" ? "user" : "lead",
      mergedHead: action.mergedHead,
      acceptedInLoop: acceptanceLoop(attempt),
      receipts: weighed.receipts,
      findings: d.ctx.mergeFindings ?? [],
      ...acceptedEvidence(weighed),
    })
  );
  d.notify(NotificationItem.cases.Settled.make({ attemptId: attempt.id, state: "accepted" }));
};

export const review = (d: GraphDecision, command: GraphCommand<"Review">) => {
  const paused = sendBackPauseRefusal(d.record.graph, d.ctx.binding, command);

  if (paused !== null) return d.reject(paused.code, paused.message, paused.fix);
  const reviewed = reviewedAttempt(d, command);

  if (reviewed === undefined) return;

  // A review by the Lead or the user supersedes the Inspection still reading this Claim.
  const attempt = endInspection(d, reviewed, "review", "The Lead or the user reviewed the Claim");

  const fields = () => ({
    ...d.fields(),
    attemptId: attempt.id,
    attemptRevision: attempt.revision + 1,
  });

  if (Predicate.isTagged(command.action, "Stop")) {
    d.emit(
      ConstellationEvent.cases.AttemptSettled.make({
        ...fields(),
        outcome: "lost",
        reason: command.action.reason,
      })
    );
    d.notify(NotificationItem.cases.Settled.make({ attemptId: attempt.id, state: "lost" }));

    return;
  }

  if (
    !(attempt.state === "blocked" && Predicate.isTagged(command.action, "SendBack")) &&
    (attempt.state !== "review" || attempt.claim === null)
  ) {
    d.reject(
      "E-REVIEW",
      `Attempt ${attempt.id} has no Claim to review`,
      "Wait for a Claim or stop the Attempt."
    );

    return;
  }

  if (reviewMetadata(d, command, attempt)) return;

  if (Predicate.isTagged(command.action, "Accept")) return accept(d, attempt, command.action);

  if (!Predicate.isTagged(command.action, "SendBack")) return;

  d.emit(
    ConstellationEvent.cases.AttemptRejected.make({
      ...fields(),
      reason: command.action.reason,
      by: d.ctx.binding.kind === "user" ? "user" : "lead",
      actor: d.actor(),
    })
  );

  const cause =
    command.action.mergeConflictBase === null
      ? AttemptCause.cases.SentBack.make({ ref: attempt.id })
      : AttemptCause.cases.MergeConflict.make({
          ref: attempt.id,
          base: command.action.mergeConflictBase,
        });

  startAttempt(d, attempt.taskId, cause);

  if (d.findings.length === 0)
    d.notify(NotificationItem.cases.Settled.make({ attemptId: attempt.id, state: "rejected" }));
};

const validateClaimHead = (
  d: GraphDecision,
  command: GraphCommand<"WorkerClaim">,
  attempt: Attempt
) => {
  const probe = d.ctx.claimProbe;

  if (probe === null)
    d.reject(
      "E-CLAIM-PROBE",
      "The worker's git state has not been checked",
      "Validate the worktree on the worker's Host before claiming."
    );
  else {
    if (probe.dirtyPaths.length > 0)
      d.reject(
        "E-CLAIM-DIRTY",
        `Uncommitted paths: ${probe.dirtyPaths.join(", ")}`,
        "Commit or remove the uncommitted changes and claim again."
      );

    if (
      command.claim.branch !== attempt.branch ||
      probe.branch !== attempt.branch ||
      probe.head !== command.claim.head
    )
      d.reject(
        "E-CLAIM-HEAD",
        `The Claim names ${command.claim.branch} at ${command.claim.head}; ${attempt.branch} is at ${probe.head}`,
        `Claim branch ${attempt.branch} with head ${probe.head} (or an unambiguous prefix of it) once it holds your work.`
      );
  }
};

const claimQuestions = (
  d: GraphDecision,
  command: GraphCommand<"WorkerClaim">,
  attempt: Attempt
) => {
  const questions = new Set<string>();
  const freshQuestions = [];

  for (const question of command.claim.questions) {
    const existing = d.record.questions.get(questionKey(attempt.id, question.id));

    const sameOpen =
      existing?.answer === null &&
      existing.question.to === question.to &&
      existing.question.text === question.text &&
      existing.question.blocking === question.blocking;

    // An open question is repeated under its own id, which an older Daemon may have taken in any shape.
    if (existing === undefined) validateQuestionId(d, question.id);

    if (questions.has(question.id) || (existing !== undefined && !sameOpen))
      d.reject(
        "E-QUESTION-EXISTS",
        `Question ${question.id} already exists`,
        "Use a fresh question id."
      );
    questions.add(question.id);

    if (existing === undefined) freshQuestions.push(question);
  }

  return freshQuestions;
};

/** An earlier sent-back Attempt on the same Task whose Claim had this head. */
export const rejectedHead = (
  graph: Pick<Constellation, "attempts">,
  attempt: Attempt,
  head: string
) =>
  graph.attempts.find(
    (a) =>
      a.taskId === attempt.taskId &&
      a.id !== attempt.id &&
      a.state === "rejected" &&
      a.claim?.head === head
  );

/** The first line of a send-back reason, quoted, so no line separator starts a row (ENG-1293). */
const firstLine = (reason: string) =>
  frameInline(reason.split(/[\n\r\v\f\u0085\u2028\u2029]/u)[0] ?? "");

export const rejectedHeadMessage = (head: string, rejected: Attempt) =>
  `Head ${head} was sent back on Attempt ${rejected.id}${rejected.rejectionReason === null ? "" : `: ${firstLine(rejected.rejectionReason)}`}`;

/** A disposition is a decision that names the head; the worker says why it stands unchanged. */
export const claimDisposes = (claim: Claim) =>
  claim.decisions.some((decision) => decision.includes(claim.head));

export const claim = (d: GraphDecision, command: GraphCommand<"WorkerClaim">, attempt: Attempt) => {
  validateClaimHead(d, command, attempt);

  if (
    command.claim.receipts.some(
      (r) => CheckReceipt.guards.Verified(r) && !receiptBelongsTo(r.item, attempt)
    )
  )
    d.findings.push(foreignReceipt());

  if (attempt.state !== "working" && attempt.state !== "review")
    d.reject(
      "E-CLAIM-STATE",
      `Attempt ${attempt.id} is ${attempt.state}`,
      Match.value(attempt.state).pipe(
        Match.when(
          "blocked",
          () => "Wait for its dependencies or a Lead message to resume the Attempt."
        ),
        Match.when(
          "rejected",
          () =>
            "This Attempt was sent back. The new Attempt starts after this Turn ends; use its tools when it begins."
        ),
        Match.orElse(() => "Review its existing Claim.")
      )
    );

  if (attempt.state === "review" && command.claim.head === attempt.claim?.head)
    d.reject(
      "E-CLAIM-UNCHANGED",
      "The current branch head is already in review",
      "Commit the additional work before claiming again, or review the existing Claim."
    );

  if (d.ctx.unfinishedSweep !== undefined)
    d.reject(
      "E-SWEEP-RUNNING",
      `Sweep ${d.ctx.unfinishedSweep} is still running, so what ${attempt.taskId} covered is not recorded`,
      "Call sweep_finish with what you checked and what you did not, then claim again."
    );

  const rejected = rejectedHead(d.record.graph, attempt, command.claim.head);

  if (rejected !== undefined && !claimDisposes(command.claim))
    d.reject(
      "E-CLAIM-REJECTED-HEAD",
      rejectedHeadMessage(command.claim.head, rejected),
      "Commit the fix and claim the new head, or add a decision naming this head and why it stands."
    );

  const freshQuestions = claimQuestions(d, command, attempt);

  if (d.findings.length > 0) return;
  d.emit(
    ConstellationEvent.cases.AttemptClaimed.make({
      ...d.fields(),
      attemptId: attempt.id,
      attemptRevision: attempt.revision + 1,
      claim: Claim.make(
        Struct.assign(command.claim, {
          receipts: namedReceipts(command.claim.receipts, d.ctx.recordedChecks, attempt),
        })
      ),
    })
  );
  claimed(d, attempt);

  for (const question of freshQuestions) ask(d, attempt.id, question);
};
