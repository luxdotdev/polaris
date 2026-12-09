import { AnswerAction, ConstellationCommand, LEAD_QUESTION_ATTEMPT_ID } from "@polaris/protocol";
import { Effect } from "effect";
import type { NavigatorHookContext, NavigatorHooks } from "./navigator.ts";

const C = ConstellationCommand.cases;

const questionAttempt = (context: NavigatorHookContext, task: string) =>
  task === LEAD_QUESTION_ATTEMPT_ID
    ? Effect.succeed(LEAD_QUESTION_ATTEMPT_ID)
    : context.attempt(task);

/** The decider checks which questions the bound Navigator may answer or escalate (ADR 0124). */
export const navigatorQuestionHooks: Pick<NavigatorHooks, "answer" | "escalate"> = {
  answer: (input, context) =>
    Effect.flatMap(questionAttempt(context, input.task), (attemptId) =>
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
    Effect.flatMap(questionAttempt(context, input.task), (attemptId) =>
      context.submit(
        C.Escalate.make({
          constellationId: context.binding.constellationId,
          attemptId,
          questionId: input.questionId,
        })
      )
    ),
};
