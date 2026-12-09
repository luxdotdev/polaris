/**
 * A graph's open questions: the Lead's and those on live Attempts. The Daemon keeps them in
 * `openQuestions`, apart from the Lead's delivery queue, which each digest empties (ENG-265).
 */
import {
  LEAD_QUESTION_ATTEMPT_ID,
  liveQuestions,
  OpenQuestion,
  waitsOnUser,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { ConstellationData } from "./types.ts";

export type OpenQuestionData = NonNullable<ConstellationData["openQuestions"]>[number];

/** The questions some notifications ask, as open questions: how previews seed a graph. */
export const questionsIn = (
  notifications: ConstellationData["pendingNotifications"]
): Array<OpenQuestion> =>
  notifications.flatMap(({ item, queuedAt }) =>
    Predicate.isTagged(item, "Question")
      ? [
          new OpenQuestion({
            attemptId: item.attemptId,
            question: item.question,
            askedAt: queuedAt,
            routedTo: item.routedTo,
          }),
        ]
      : []
  );

export const openQuestionsOf = (c: ConstellationData): ReadonlyArray<OpenQuestionData> =>
  liveQuestions(c.openQuestions ?? [], c.attempts);

/** The open questions waiting on the user, oldest first: none a Navigator holds (ADR 0124). */
export const userQuestions = (c: ConstellationData): ReadonlyArray<OpenQuestionData> =>
  openQuestionsOf(c)
    .filter(waitsOnUser)
    .toSorted((a, b) => a.askedAt.localeCompare(b.askedAt));

/** A user question as the Lead chat's card shows it: who asks. */
export interface AskedQuestion {
  readonly attemptId: OpenQuestionData["attemptId"];
  readonly question: OpenQuestionData["question"];
  readonly taskId: string;
}

/** Open user questions the Lead chat pins above its composer (ENG-345). */
export const leadQuestions = (c: ConstellationData): ReadonlyArray<AskedQuestion> =>
  userQuestions(c).flatMap((q) => {
    const taskId =
      q.attemptId === LEAD_QUESTION_ATTEMPT_ID
        ? "the lead"
        : c.attempts.find((a) => a.id === q.attemptId)?.taskId;

    return taskId === undefined ? [] : [{ attemptId: q.attemptId, question: q.question, taskId }];
  });
