import type { SessionId } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { acceptedBlockInput } from "../blocked.ts";
import { operatorRecipients, workerMessageAttempts } from "../heldMessages.ts";
import { inputDeliveryKey } from "../../store/constellation.ts";

export interface PendingInput {
  readonly id: string;
  readonly sessionId: SessionId;
  readonly text: string;
  /** Worker role, including when a Gate shares the Lead Session. */
  readonly worker: boolean;
  readonly boundary?: "answer" | "amendment";
  readonly revision?: number;
}

const operatorText = (
  message: ConstellationRecord["messages"] extends ReadonlyMap<string, infer M> ? M : never
) => {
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

  const kind = message.amend === true ? "Attempt amendment from the Lead" : "operator message";

  const text =
    message.questionId === null ? message.text : `Answer to ${message.questionId}: ${message.text}`;

  return `Polaris ${kind} · ${message.id}\n${authority}\n\n${text}`;
};

const messageBoundary = (
  message: ConstellationRecord["messages"] extends ReadonlyMap<string, infer M> ? M : never
): NonNullable<PendingInput["boundary"]> | null => {
  if (!Predicate.isTagged(message.target, "Worker")) return null;

  if (message.questionId !== null) return "answer";

  return message.amend === true ? "amendment" : null;
};

export const pendingInputs = (record: ConstellationRecord): ReadonlyArray<PendingInput> => {
  const inputs: Array<PendingInput> = [];

  for (const message of record.messages.values()) {
    const target = message.target;

    const sessions = Predicate.isTagged(target, "Lead")
      ? operatorRecipients(record, message)
      : workerMessageAttempts(record, message).flatMap((a) =>
          a.state === "working" || a.state === "blocked" ? [a.sessionId] : []
        );

    const boundary = messageBoundary(message);

    for (const sessionId of sessions) {
      const input = {
        id: message.id,
        sessionId,
        text: operatorText(message),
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
        text: `Polaris peer message from ${from?.taskId ?? peer.from}\n\n${peer.text}`,
      });
  }

  for (const attempt of record.graph.attempts) {
    const input = acceptedBlockInput(record, attempt);

    if (input !== null) inputs.push({ ...input, worker: true });
  }

  return inputs.filter((i) => !record.inputDeliveries.has(inputDeliveryKey(i.id, i.sessionId)));
};
