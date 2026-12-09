import { type ConstellationEvent, MessageTarget, NotificationItem } from "@polaris/protocol";
import type { ConstellationRecord } from "../../store/constellation.ts";

/** Deciding something is not news to the Lead that decided it. */
export const leadAlreadyKnows = (
  record: ConstellationRecord,
  event: typeof ConstellationEvent.cases.NotificationQueued.Type
): boolean => {
  const { item } = event.notification;

  if (NotificationItem.guards.Settled(item) && item.state === "rejected")
    return record.graph.attempts.find((a) => a.id === item.attemptId)?.rejectedBy === "lead";

  if (!NotificationItem.guards.QuestionAnswered(item)) return false;

  // The Answer decision queues this immediately after its durable answer message.
  const answer = record.sentMessages.get(`${event.constellationId}:${event.revision - 1}:answer`);

  return (
    answer?.by === "lead" &&
    answer.questionId === item.questionId &&
    MessageTarget.guards.Worker(answer.target) &&
    answer.target.attemptId === item.attemptId
  );
};
