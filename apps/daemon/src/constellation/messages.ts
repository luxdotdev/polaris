import {
  type Attempt,
  type AttemptId,
  ConstellationEvent,
  MessageTarget,
  NotificationItem,
  Task,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { GraphCommand } from "../engine/constellation.inputs.ts";
import { questionKey } from "../store/constellation.ts";
import { taskData } from "./data.ts";
import { GraphDecision } from "./decision.ts";
import { HELD_PER_TASK, holdForNextAttempt, liveWorkers, waitingFor } from "./heldMessages.ts";
import { fixRound } from "./loop/plan.ts";
import { validateGraph, validateTaskId } from "./plan.ts";
import { activeAttempt, latestAttempt } from "./projections.ts";

/**
 * A worker message needs a Task that will hear it: its live Attempt, or the next one when the
 * Task has settled without being accepted (held, `heldMessages.ts`). Returns the Attempt to hold for.
 */
const targetFindings = (d: GraphDecision, attemptId: AttemptId): Attempt | null => {
  const graph = d.record.graph;
  const attempt = graph.attempts.find((a) => a.id === attemptId);
  const task = graph.tasks.find((t) => t.id === attempt?.taskId);
  const latest = attempt === undefined ? undefined : latestAttempt(graph, attempt.taskId);
  const live = `Live workers: ${liveWorkers(d.record)}.`;

  if (attempt === undefined || task === undefined)
    d.reject("E-TARGET", "The message target is not an Attempt of this Constellation", live);
  else if (latest?.id !== attempt.id)
    d.reject(
      "E-TARGET",
      `Attempt ${attempt.id} is not Task ${task.id}'s latest Attempt`,
      `Message ${task.id} by its Task id. ${live}`
    );
  else if (task.canceled)
    d.reject("E-TARGET", `Task ${task.id} is canceled and will not start again`, live);
  else if (attempt.state === "accepted")
    d.reject("E-TARGET", `Task ${task.id} is accepted and has no worker to hear it`, live);
  else if (!activeAttempt(attempt) && waitingFor(d.record, task.id).length >= HELD_PER_TASK)
    d.reject(
      "E-HOLD-LIMIT",
      `Task ${task.id} already holds ${HELD_PER_TASK} messages for its next Attempt`,
      `Start its next Attempt, or put the rest in one message. ${live}`
    );
  else if (!activeAttempt(attempt)) return attempt;

  return null;
};

/** Who an operator message is from: the binding is the user's or the Lead's. */
const sender = (d: GraphDecision) => (d.ctx.binding.kind === "user" ? "user" : "lead");

export const message = (d: GraphDecision, command: GraphCommand<"Message">) => {
  if (
    command.authority !== undefined &&
    command.authority !== "conversation" &&
    d.ctx.binding.kind !== "user"
  )
    d.reject(
      "E-AUTHORITY",
      "Only the user may confer decision authority",
      "Send an ordinary conversation message."
    );
  const target = command.target;

  const settled = Predicate.isTagged(target, "Worker") ? targetFindings(d, target.attemptId) : null;

  if (d.findings.length > 0) return;
  const fields = d.fields();
  const id = `${fields.constellationId}:${fields.revision}:message`;
  d.emit(
    ConstellationEvent.cases.OperatorMessageSent.make({
      ...fields,
      id,
      authority: command.authority ?? "conversation",
      target: command.target,
      text: command.text,
      questionId: null,
      actor: d.actor(),
      by: sender(d),
    })
  );

  if (settled !== null) holdForNextAttempt(d, id, settled);

  if (d.ctx.binding.kind === "user")
    d.notify(
      NotificationItem.cases.OperatorMessage.make({
        messageId: id,
        text: command.text,
        actor: d.actor(),
      })
    );
};

export const answer = (d: GraphDecision, command: GraphCommand<"Answer">) => {
  if (Predicate.isTagged(command.action, "Proposal")) {
    const proposal = d.record.proposals.get(command.action.proposalId);

    if (proposal === undefined) {
      d.reject(
        "E-PROPOSAL",
        "The proposal is unknown or already answered",
        "Read status for open proposals."
      );

      return;
    }

    if (!command.action.accept) {
      d.emit(
        ConstellationEvent.cases.ProposalDeclined.make({
          ...d.fields(),
          proposalId: command.action.proposalId,
          reason: command.action.reason,
        })
      );

      return;
    }

    const drafted = new Task({ ...taskData(proposal.task), revision: 0, canceled: false });

    const task = new Task({
      ...taskData(proposal.task),
      round: fixRound(d.record.graph, [...d.record.graph.tasks, drafted], drafted.id),
      revision: 0,
      canceled: false,
    });

    validateTaskId(
      d,
      task.id,
      "Decline the proposal and propose a Task id of letters, digits, - and _."
    );

    if (task.sweep !== null)
      d.reject(
        "E-SWEEP-PROPOSAL",
        `Proposed Task ${task.id} declares paired Sweeps`,
        "Decline the proposal and declare the review Task with plan, which declares its worker Tasks."
      );

    if (d.record.graph.tasks.some((t) => t.id === task.id))
      d.reject(
        "E-TASK-EXISTS",
        `Task ${task.id} already exists`,
        "Decline the proposal and propose a fresh Task id."
      );
    validateGraph(d, [...d.record.graph.tasks, task]);

    if (d.findings.length === 0)
      d.emit(
        ConstellationEvent.cases.ProposalAccepted.make({
          ...d.fields(),
          proposalId: command.action.proposalId,
          task,
        })
      );

    return;
  }

  const { attemptId, questionId, text } = command.action;
  const question = d.record.questions.get(questionKey(attemptId, questionId));

  if (question === undefined || question.answer !== null) {
    d.reject(
      "E-QUESTION",
      "The question is unknown or already answered",
      "Read status for open questions."
    );

    return;
  }

  if (
    !d.record.graph.openQuestions.some(
      (q) => q.attemptId === attemptId && q.question.id === questionId
    )
  ) {
    d.reject(
      "E-QUESTION-CLOSED",
      `Question ${questionId} closed when Attempt ${attemptId} settled`,
      "Message the Task's current worker if the answer still matters."
    );

    return;
  }

  if (question.question.to === "user" && d.ctx.binding.kind !== "user") {
    d.reject(
      "E-AUTHORITY",
      "This question is addressed to the user",
      "Leave the question in Needs you for the user."
    );

    return;
  }

  const fields = d.fields();
  d.emit(
    ConstellationEvent.cases.OperatorMessageSent.make({
      ...fields,
      id: `${fields.constellationId}:${fields.revision}:answer`,
      authority: "conversation",
      target: MessageTarget.cases.Worker.make({ attemptId }),
      text,
      questionId,
      actor: d.actor(),
      by: sender(d),
    })
  );
  d.notify(
    NotificationItem.cases.QuestionAnswered.make({ attemptId, questionId, text, actor: d.actor() })
  );
};
