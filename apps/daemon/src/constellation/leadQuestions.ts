import { type ConstellationNotification, type NotificationItem } from "@polaris/protocol";
import { Predicate } from "effect";
import { questionKey, type ConstellationRecord } from "../store/constellation.ts";

type Question = Extract<NotificationItem, { _tag: "Question" }>;

const leadQuestion = (item: NotificationItem): item is Question =>
  Predicate.isTagged(item, "Question") && item.question.to === "lead";

export const needsLeadQuestionBoundary = (pending: ReadonlyArray<ConstellationNotification>) =>
  pending.some(({ item }) => leadQuestion(item));

/** Open questions survive their delivery receipt; on startup give the Lead another chance to answer. */
export const unqueuedLeadQuestions = (record: ConstellationRecord) => {
  if (record.graph.state !== "running" && record.graph.state !== "paused") return [];

  const waiting = new Set(
    record.graph.openQuestions.flatMap(({ attemptId, question }) =>
      question.to === "lead" ? [questionKey(attemptId, question.id)] : []
    )
  );

  if (waiting.size === 0) return [];

  for (const { item } of record.graph.pendingNotifications)
    if (leadQuestion(item)) waiting.delete(questionKey(item.attemptId, item.question.id));

  const items: Question[] = [];

  for (const { item } of record.notifications.values())
    if (leadQuestion(item) && waiting.delete(questionKey(item.attemptId, item.question.id)))
      items.push(item);

  return items;
};
