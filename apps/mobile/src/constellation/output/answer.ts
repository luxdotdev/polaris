/**
 * Answers a worker's question to the user as the Desktop App does (Needs you, AnswerField): the
 * `constellation.answer` command on the graph's Host, so the Daemon closes the question.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import { AnswerAction, AttemptId, ConstellationId } from "@polaris/protocol";
import { Effect } from "effect";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import { newCommandId, VerdictRefused } from "../verdict.ts";
import type { Ask } from "./model.ts";

export const answerQuestion = (
  client: DaemonClient,
  constellationId: string,
  ask: Pick<Ask, "attemptId" | "questionId">,
  text: string
) =>
  client["constellation.answer"]({
    commandId: newCommandId(),
    constellationId: ConstellationId.make(constellationId),
    action: AnswerAction.cases.Question.make({
      attemptId: AttemptId.make(ask.attemptId),
      questionId: ask.questionId,
      text,
    }),
  }).pipe(
    Effect.catchTag("ConstellationRejected", (e) => Effect.fail(new VerdictRefused(e.findings))),
    Effect.asVoid
  );

/** Sends an answer; resolves to null once the Host has it, else to what went wrong. */
export type AnswerQuestion = (ask: Ask, text: string) => Promise<string | null>;

/** Answers go to the Host that owns the graph, whichever Host the worker runs on. */
export const answerOn =
  (graphHost: Pick<HostConnection, "run">, constellationId: string): AnswerQuestion =>
  (ask, text) =>
    graphHost
      .run((client) => answerQuestion(client, constellationId, ask, text.trim()))
      .then(
        () => null,
        (error: Error) => error.message
      );
