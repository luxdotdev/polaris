import { AnswerAction, ConstellationCommand } from "@polaris/protocol";
import { Effect } from "effect";
import type { NavigatorHooks } from "./navigator.ts";

const C = ConstellationCommand.cases;

/**
 * The Navigator's `answer` and `escalate` (ADR 0122): each names a question by its short Task
 * id and submits as the bound session; the decider checks who may answer or escalate it.
 */
export const navigatorQuestionHooks: Pick<NavigatorHooks, "answer" | "escalate"> = {
  answer: (input, context) =>
    Effect.flatMap(context.attempt(input.task), (attemptId) =>
      context.submit(
        C.Answer.make({
          constellationId: context.binding.constellationId,
          action: AnswerAction.cases.Question.make({
            attemptId,
            questionId: input.questionId,
            text: input.text,
          }),
        })
      )
    ),
  escalate: (input, context) =>
    Effect.flatMap(context.attempt(input.task), (attemptId) =>
      context.submit(
        C.Escalate.make({
          constellationId: context.binding.constellationId,
          attemptId,
          questionId: input.questionId,
        })
      )
    ),
};
