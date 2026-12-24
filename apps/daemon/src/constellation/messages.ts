import {
  type Attempt,
  type AttemptId,
  type Constellation,
  type ConstellationCommand,
  ConstellationEvent,
  ConstellationQuestion,
  LEAD_QUESTION_ATTEMPT_ID,
  MessageTarget,
  NotificationItem,
  QuestionDraft,
  type QuestionRoute,
  type SessionId,
  type SessionState,
  type TurnId,
  Task,
  type TaskDefinition,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { ConstellationContext, GraphCommand } from "../engine/constellation.inputs.ts";
import {
  type ConstellationRecord,
  type GraphQuestion,
  questionKey,
} from "../store/constellation.ts";
import { taskData } from "./data.ts";
import { GraphDecision } from "./decision.ts";
import { HELD_PER_TASK, holdForNextAttempt, liveWorkers, waitingFor } from "./heldMessages.ts";
import { fixRound } from "./loop/plan.ts";
import { questionRef, refersToQuestion, taskRef, validateGraph, validateTaskId } from "./plan.ts";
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

/** Who an operator message is from: the user, the attached Navigator, or the Lead. */
const sender = (d: GraphDecision): "user" | "navigator" | "lead" => {
  if (d.ctx.binding.kind === "user") return "user";

  return d.ctx.binding.sessionId === d.record.graph.navigatorSessionId ? "navigator" : "lead";
};

const isNavigator = (ctx: ConstellationContext, graph: Constellation) =>
  ctx.binding.kind === "session" && ctx.binding.sessionId === graph.navigatorSessionId;

/**
 * The attached Navigator may answer or escalate a worker's question (ADR 0124); `answer` and
 * `escalate` then check the question itself. A proposal stays the Lead's.
 */
export const navigatorHandlesQuestion = (
  command: ConstellationCommand,
  ctx: ConstellationContext,
  graph: Constellation
) =>
  isNavigator(ctx, graph) &&
  (Predicate.isTagged(command, "Escalate") ||
    (Predicate.isTagged(command, "Answer") && Predicate.isTagged(command.action, "Question")));

// A Navigator in one of these has no Turn to answer in: its questions fall back to the user.
const AWAY = new Set<SessionState>(["dormant", "failed", "limited", "archived"]);

/** Whether an attached Navigator in this state, or with no session known, can't take a question. */
export const navigatorAway = (state: SessionState | undefined) =>
  state === undefined || AWAY.has(state);

/** The Navigator's Session State for `ConstellationContext`; undefined without one or its session. */
export const navigatorStateOf = (
  sessions: ReadonlyMap<SessionId, { readonly session: { readonly state: SessionState } }>,
  graph: Constellation | undefined
) =>
  graph?.navigatorSessionId == null
    ? undefined
    : sessions.get(graph.navigatorSessionId)?.session.state;

/**
 * Where a question waits as it is asked (ADR 0124): one to the user goes to an attached, live
 * Navigator, and to the user when it is away or its session unknown. Null without a Navigator.
 */
export const routeOf = (
  graph: Constellation,
  question: ConstellationQuestion,
  navigatorState: SessionState | undefined
): QuestionRoute | null => {
  if (question.to !== "user" || graph.navigatorSessionId == null) return null;

  return navigatorAway(navigatorState) ? "user" : "navigator";
};

const MINTED = /^q(\d+)$/;

/**
 * A draft's id: the next `q<n>` past every `q`-id its Attempt used, from the durable question
 * record, so answered questions and other Hosts' asks count too (ENG-1234).
 */
export const withQuestionId = (
  record: ConstellationRecord,
  attemptId: AttemptId,
  question: ConstellationQuestion | QuestionDraft
): ConstellationQuestion => {
  if (!(question instanceof QuestionDraft)) return question;
  let highest = 0;

  for (const asked of record.questions.values()) {
    const n = asked.attemptId === attemptId ? MINTED.exec(asked.question.id)?.[1] : undefined;

    if (n !== undefined) highest = Math.max(highest, Number(n));
  }

  return new ConstellationQuestion({
    id: `q${highest + 1}`,
    to: question.to,
    text: question.text,
    blocking: question.blocking,
  });
};

/** Queues a question with its route recorded beside it. */
export const ask = (
  d: GraphDecision,
  attemptId: AttemptId,
  question: ConstellationQuestion,
  leadTurnId?: TurnId
) => {
  const fields = {
    attemptId,
    question,
    routedTo: routeOf(d.record.graph, question, d.ctx.navigatorState),
  };

  return d.notify(
    NotificationItem.cases.Question.make(
      leadTurnId === undefined ? fields : { ...fields, leadTurnId }
    )
  );
};

export const leadAsk = (d: GraphDecision, { text, blocking }: GraphCommand<"LeadAsk">) => {
  const { graph } = d.record;
  const { binding, leadTurnId } = d.ctx;

  if (binding.kind !== "session" || binding.sessionId !== graph.leadSessionId) {
    d.reject(
      "E-AUTHORITY",
      "Only the current Lead can ask here",
      "Use the current Lead's ask tool."
    );
  } else if (graph.navigatorSessionId == null) {
    d.reject(
      "E-NO-NAVIGATOR",
      "The Lead's ask tool requires an attached Navigator",
      "Ask the user directly in your Turn when you have no Navigator."
    );
  } else {
    const draft = new QuestionDraft({ to: "user", text, blocking });
    const question = withQuestionId(d.record, LEAD_QUESTION_ATTEMPT_ID, draft);

    ask(d, LEAD_QUESTION_ATTEMPT_ID, question, leadTurnId);
  }
};

const checkNavigatorTarget = (d: GraphDecision) => {
  const { binding } = d.ctx;
  const graph = d.record.graph;

  if (binding.kind !== "session" || binding.sessionId !== graph.leadSessionId)
    d.reject(
      "E-AUTHORITY",
      "Only the Lead sends a Navigator message here",
      "Send a Turn to the Navigator instead."
    );
  else if (graph.navigatorSessionId == null)
    d.reject(
      "E-TARGET",
      "This Constellation has no attached Navigator",
      "Continue with the Lead or message a worker by Task id."
    );
};

const checkAmendment = (d: GraphDecision, command: GraphCommand<"Message">) => {
  const { binding } = d.ctx;
  const { graph } = d.record;
  const target = command.target;

  if (
    binding.kind !== "session" ||
    binding.sessionId !== graph.leadSessionId ||
    (command.authority !== undefined && command.authority !== "conversation")
  )
    d.reject(
      "E-AUTHORITY",
      "Only the current Lead can amend an Attempt as conversation",
      "Use amend_attempt as the current Lead; only the user can grant approvals."
    );
  else if (
    !Predicate.isTagged(target, "Worker") ||
    !graph.attempts.some(
      (a) => a.id === target.attemptId && (a.state === "working" || a.state === "blocked")
    )
  )
    d.reject(
      "E-AMEND-STATE",
      "The amendment requires a working or blocked Attempt",
      "Read status. Use message for a worker that has not started its next Attempt, or review a Claim already in review."
    );
};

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

  if (command.amend === true) checkAmendment(d, command);

  if (Predicate.isTagged(target, "Navigator")) checkNavigatorTarget(d);
  const settled = Predicate.isTagged(target, "Worker") ? targetFindings(d, target.attemptId) : null;

  if (d.findings.length > 0) return;
  const fields = d.fields();
  const id = `${fields.constellationId}:${fields.revision}:message`;

  const sent = {
    ...fields,
    id,
    authority: command.authority ?? "conversation",
    target: command.target,
    text: command.text,
    questionId: null,
    actor: d.actor(),
    by: sender(d),
  };

  d.emit(
    ConstellationEvent.cases.OperatorMessageSent.make(
      command.amend === true ? { ...sent, amend: true } : sent
    )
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

const TO_LEAD = [
  "E-AUTHORITY",
  "This question is addressed to the Lead",
  "Leave it for the Lead, or steer the Lead with message_lead.",
] as const;

const NEEDS_YOU = "Leave the question in Needs you for the user.";

/** The user answers any question; the Lead its own; the Navigator the user's until it escalates. */
const mayAnswer = (d: GraphDecision, question: GraphQuestion) => {
  if (d.ctx.binding.kind === "user") return true;
  const navigator = isNavigator(d.ctx, d.record.graph);
  const toUser = question.question.to === "user";

  if (toUser ? navigator && !question.escalated : !navigator) return true;

  if (!toUser) d.reject(...TO_LEAD);
  else if (navigator) d.reject("E-AUTHORITY", "This question was escalated to the user", NEEDS_YOU);
  else d.reject("E-AUTHORITY", "This question is addressed to the user", NEEDS_YOU);

  return false;
};

/** The Attempt's question by its id, else the only open one shown as `given` (ENG-1779). */
const questionIdOf = (d: GraphDecision, attemptId: AttemptId, given: string) => {
  if (d.record.questions.has(questionKey(attemptId, given))) return given;

  const shown = d.record.graph.openQuestions.filter(
    (q) => q.attemptId === attemptId && refersToQuestion(given, q.question.id)
  );

  return shown.length === 1 ? shown[0]!.question.id : given;
};

/** An open question, or the refusal that says why it is not. */
const openQuestion = (d: GraphDecision, attemptId: AttemptId, given: string) => {
  const questionId = questionIdOf(d, attemptId, given);
  const question = d.record.questions.get(questionKey(attemptId, questionId));

  if (question === undefined || question.answer !== null) {
    d.reject(
      "E-QUESTION",
      "The question is unknown or already answered",
      "Read status for open questions."
    );

    return undefined;
  }

  if (
    !d.record.graph.openQuestions.some(
      (q) => q.attemptId === attemptId && q.question.id === questionId
    )
  ) {
    d.reject(
      "E-QUESTION-CLOSED",
      `Question ${questionRef(questionId)} closed when Attempt ${attemptId} settled`,
      "Message the Task's current worker if the answer still matters."
    );

    return undefined;
  }

  return question;
};

/** The Navigator passes a question to the user up to the user, once; then only the user answers. */
export const escalate = (d: GraphDecision, command: GraphCommand<"Escalate">) => {
  if (!isNavigator(d.ctx, d.record.graph)) {
    d.reject(
      "E-AUTHORITY",
      "Only the Constellation's Navigator escalates a question",
      "Answer the question, or leave it where it is."
    );

    return;
  }

  const question = openQuestion(d, command.attemptId, command.questionId);

  if (question === undefined) return;

  if (question.question.to !== "user") d.reject(...TO_LEAD);
  else if (question.escalated)
    d.reject("E-ESCALATED", "The question is already escalated to the user", NEEDS_YOU);
  else
    d.emit(
      ConstellationEvent.cases.QuestionEscalated.make({
        ...d.fields(),
        attemptId: command.attemptId,
        questionId: question.question.id,
      })
    );
};

/** An accepted proposal declares its Task, when the graph still takes it. */
const acceptProposal = (d: GraphDecision, proposalId: string, proposed: TaskDefinition) => {
  const drafted = new Task({ ...taskData(proposed), revision: 0, canceled: false });

  const task = new Task({
    ...taskData(proposed),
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
      `Proposed Task ${taskRef(task.id)} declares paired Sweeps`,
      "Decline the proposal and declare the review Task with plan, which declares its worker Tasks."
    );

  if (d.record.graph.tasks.some((t) => t.id === task.id))
    d.reject(
      "E-TASK-EXISTS",
      `Task ${taskRef(task.id)} already exists`,
      "Decline the proposal and propose a fresh Task id."
    );
  validateGraph(d, [...d.record.graph.tasks, task]);

  if (d.findings.length === 0)
    d.emit(
      ConstellationEvent.cases.ProposalAccepted.make({
        ...d.fields(),
        proposalId,
        task,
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
          authorSessionId: d.ctx.binding.kind === "session" ? d.ctx.binding.sessionId : null,
        })
      );

      return;
    }

    acceptProposal(d, command.action.proposalId, proposal.task);

    return;
  }

  const { attemptId, text } = command.action;
  const question = openQuestion(d, attemptId, command.action.questionId);

  if (question === undefined || !mayAnswer(d, question)) return;
  const questionId = question.question.id;

  const fields = d.fields();
  const addressedToLead = attemptId === LEAD_QUESTION_ATTEMPT_ID;

  d.emit(
    ConstellationEvent.cases.OperatorMessageSent.make({
      ...fields,
      id: `${fields.constellationId}:${fields.revision}:answer`,
      authority: "conversation",
      target: addressedToLead
        ? MessageTarget.cases.Lead.make({})
        : MessageTarget.cases.Worker.make({ attemptId }),
      text,
      questionId,
      actor: d.actor(),
      by: sender(d),
    })
  );

  // The Lead receives its own answer directly; only worker answers also need the Lead digest.
  if (!addressedToLead)
    d.notify(
      NotificationItem.cases.QuestionAnswered.make({
        attemptId,
        questionId,
        text,
        actor: d.actor(),
      })
    );
};
