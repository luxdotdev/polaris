import { expect, test } from "bun:test";
import {
  ConstellationNotification,
  ConstellationQuestion,
  NotificationItem,
} from "@polaris/protocol";
import { AT, dispatched, draft } from "../../engine/constellation.testing.ts";
import { notificationSources } from "./privateResults.ts";

const record = dispatched();

const worker = draft().sessionId;

const asked = (id: string, text: string) =>
  notificationSources(
    record,
    new ConstellationNotification({
      id: "n1",
      queuedAt: AT,
      item: NotificationItem.cases.Question.make({
        attemptId: draft().id,
        question: new ConstellationQuestion({ id, to: "lead", text, blocking: false }),
      }),
    })
  );

test("an older question's own words in its id are its worker's, with or without text (V-81)", () => {
  expect(asked("c2VjcmV0LXRva2Vu", " ")).toEqual([worker]);
  expect(asked("q1", "Which base?")).toEqual([worker]);
  expect(asked("q1", " ")).toEqual([]);
});

test("an answer line repeats the id, so an older one is its worker's too (V-81)", () => {
  const answered = (questionId: string) =>
    notificationSources(
      record,
      new ConstellationNotification({
        id: "n1",
        queuedAt: AT,
        item: NotificationItem.cases.QuestionAnswered.make({
          attemptId: draft().id,
          questionId,
          text: "",
        }),
      })
    );

  expect(answered("c2VjcmV0LXRva2Vu")).toEqual([worker]);
  expect(answered("q1")).toEqual([]);
});
