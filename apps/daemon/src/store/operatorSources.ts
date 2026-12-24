import type {
  AttemptId,
  ConstellationEvent,
  ConstellationNotification,
  SessionId,
} from "@polaris/protocol";

import { Predicate } from "effect";
import { type ConstellationRecord, questionKey } from "./constellation.ts";

/** The record with who wrote the text that ended an Attempt: a send-back, a settlement or an Accept. */
export const withOutcome = (
  record: ConstellationRecord,
  id: AttemptId,
  sources: ReadonlyArray<SessionId> | undefined
): ConstellationRecord => ({
  ...record,
  outcomeSources: new Map(record.outcomeSources).set(id, sources),
});

/** Resolve the role against the graph at authorship, never the roles at later delivery. */
export const operatorSources = (
  record: ConstellationRecord,
  message: Extract<ConstellationEvent, { _tag: "OperatorMessageSent" }>
): ReadonlyArray<SessionId> | undefined => {
  const { graph } = record;

  // Editing an active Task queues its brief verbatim. Keep the field's provenance on that copy.
  if (
    message.id === `${graph.id}:${message.revision}:brief` &&
    Predicate.isTagged(message.target, "Worker")
  ) {
    const { attemptId } = message.target;
    const task = graph.attempts.find((a) => a.id === attemptId)?.taskId;

    return task === undefined ? undefined : record.taskSources.get(task)?.get(message.text);
  }

  if (message.by === "user" || message.actor != null) return [];

  if (message.by === "lead") return [graph.leadSessionId];
  const navigator = graph.navigatorSessionId;

  if (message.by === "navigator") return navigator == null ? undefined : [navigator];

  // Older events did not record the sender's role.
  return navigator == null ? [graph.leadSessionId] : [graph.leadSessionId, navigator];
};

/** An answer's digest notification repeats operator prose, not text by the Worker who asked. */
export const answerNotificationSources = (
  record: ConstellationRecord,
  notice: ConstellationNotification
) => {
  const { item } = notice;

  if (!Predicate.isTagged(item, "QuestionAnswered")) return record.operatorSources;

  const message = record.questions.get(
    questionKey(item.attemptId, item.questionId)
  )?.answerMessageId;

  return message === undefined
    ? record.operatorSources
    : new Map(record.operatorSources).set(notice.id, record.operatorSources.get(message));
};
