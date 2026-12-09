import {
  Constellation,
  type ConstellationEvent,
  MessageTarget,
  NotificationItem,
} from "@polaris/protocol";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { graphData } from "../data.ts";

/** Deciding something is not news to the Lead that decided it. */
const leadAlreadyKnows = (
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

/** History keeps every notification, even when the Lead already knows it. */
export const queueLeadNotification = (
  record: ConstellationRecord,
  graph: Constellation,
  event: typeof ConstellationEvent.cases.NotificationQueued.Type
): ConstellationRecord => {
  const { notification } = event;

  return {
    ...record,
    graph: leadAlreadyKnows(record, event)
      ? graph
      : new Constellation({
          ...graphData(graph),
          pendingNotifications: [...graph.pendingNotifications, notification],
        }),
    notifications: new Map([...record.notifications, [notification.id, notification]]),
  };
};
