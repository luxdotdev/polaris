import type { SessionId } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { acceptedBlockInput } from "../blocked.ts";
import { operatorRecipients, workerMessageAttempts } from "../heldMessages.ts";
import { inputDeliveryKey } from "../../store/constellation.ts";
import { AGENT_MESSAGE_CHARS, clipText } from "../agentText.ts";
import { isOwnerMessage } from "../userPause.ts";
import { frameText } from "./framing.ts";

export interface PendingInput {
  readonly id: string;
  readonly sessionId: SessionId;
  readonly text: string;
  /** Worker role, including when a Gate shares the Lead Session. */
  readonly worker: boolean;
  readonly boundary?: "answer" | "amendment";
  readonly revision?: number;
}

const agentText = (text: string) =>
  clipText(text, AGENT_MESSAGE_CHARS, "ask the sender for the rest");

type OperatorMessage =
  ConstellationRecord["messages"] extends ReadonlyMap<string, infer M> ? M : never;

const senderLabel = ({ by, actor }: OperatorMessage) =>
  Match.value(by).pipe(
    Match.when("lead", () => "the Lead"),
    Match.when("navigator", () => "the Navigator"),
    Match.when("user", () =>
      Predicate.isTagged(actor, "Teammate")
        ? `${frameText(actor.name, "inline")} (a Teammate)`
        : "the user"
    ),
    Match.orElse(() => "an unrecorded sender")
  );

const messageLabel = (message: OperatorMessage) => {
  const from = senderLabel(message);

  if (message.questionId !== null)
    return `answer from ${from} to question ${frameText(message.questionId, "inline")}`;

  if (message.amend === true) return `Attempt amendment from ${from}`;

  return `${message.by === "user" ? "operator message" : "message"} from ${from}`;
};

const operatorText = (message: OperatorMessage, questionOpen: boolean) => {
  const authority = Match.value(message.authority).pipe(
    Match.when("conversation", () => "Ordinary conversation. No additional decision authority."),
    Match.when(
      "recommend_and_return",
      () => "Recommend a course of action, then return the decision to the user."
    ),
    Match.when(
      "may_decide_and_continue",
      () => "The user authorizes you to decide this matter and continue."
    ),
    Match.exhaustive
  );

  const waiting = questionOpen
    ? "\nA blocking question for the user is still open. This message does not answer it."
    : "";

  return `Polaris ${messageLabel(message)} · ${frameText(message.id, "inline")}\n${authority}${waiting}\n\n${frameText(message.by === "user" ? message.text : agentText(message.text))}`;
};

const messageBoundary = (
  message: OperatorMessage
): NonNullable<PendingInput["boundary"]> | null => {
  if (!Predicate.isTagged(message.target, "Worker")) return null;

  if (message.questionId !== null) return "answer";

  return message.amend === true ? "amendment" : null;
};

export const pendingInputs = (record: ConstellationRecord): ReadonlyArray<PendingInput> => {
  const inputs: Array<PendingInput> = [];

  for (const message of record.messages.values()) {
    const target = message.target;

    const recipients = Predicate.isTagged(target, "Lead")
      ? operatorRecipients(record, message).map((sessionId) => ({ sessionId, attemptId: null }))
      : workerMessageAttempts(record, message).flatMap(({ id, sessionId, state }) =>
          state === "working" || state === "blocked" ? [{ sessionId, attemptId: id }] : []
        );

    const boundary = messageBoundary(message);

    for (const { sessionId, attemptId } of recipients) {
      const questionOpen =
        message.questionId === null &&
        attemptId !== null &&
        record.graph.openQuestions.some(
          (q) => q.attemptId === attemptId && q.question.to === "user" && q.question.blocking
        );

      const input = {
        id: message.id,
        sessionId,
        text: operatorText(message, questionOpen),
        revision: message.revision,
        worker: Predicate.isTagged(target, "Worker") || Predicate.isTagged(target, "All"),
      };

      inputs.push(boundary === null ? input : { ...input, boundary });
    }
  }

  for (const [id, peer] of record.peers) {
    const target = record.graph.attempts.find((a) => a.id === peer.to);
    const from = record.graph.attempts.find((a) => a.id === peer.from);

    if (target?.state === "working" || target?.state === "blocked")
      inputs.push({
        id,
        sessionId: target.sessionId,
        revision: peer.revision,
        worker: true,
        text: `Polaris peer message from task ${frameText(from?.taskId ?? peer.from, "inline")}\n\n${frameText(agentText(peer.text))}`,
      });
  }

  for (const attempt of record.graph.attempts) {
    const input = acceptedBlockInput(record, attempt);

    if (input !== null) inputs.push({ ...input, worker: true });
  }

  return inputs.filter((i) => !record.inputDeliveries.has(inputDeliveryKey(i.id, i.sessionId)));
};

/** Keep durable intents visible while paused; only the owner's inputs to Workers can run. */
export const pauseHoldsInput = (record: ConstellationRecord, input: PendingInput): boolean =>
  record.graph.state === "paused" &&
  (input.sessionId === record.graph.leadSessionId ||
    !isOwnerMessage(record.messages.get(input.id)));
