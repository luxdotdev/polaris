import { expect, test } from "bun:test";
import { LessonId, LessonRevision } from "@polaris/protocol";
import { memoryMutationReceipt } from "./service.ts";

test("an agent-facing mutation receipt excludes stored lesson text and provenance", () => {
  const lesson = {
    id: LessonId.make("L-7"),
    revision: LessonRevision.make(3),
    title: "Private lesson",
    body: "An earlier Turn supplied these details.",
    sourceTurn: { sessionId: "other-session", turnId: "other-turn" },
  };

  expect(memoryMutationReceipt(lesson)).toEqual({ id: lesson.id, revision: lesson.revision });
});
