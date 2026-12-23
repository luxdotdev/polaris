import type { ConstellationCommand } from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import type { GraphDecision } from "./decision.ts";

/** A message or answer an agent sends another: one worker batch's worth of text. */
export const AGENT_MESSAGE_CHARS = 32_000;

/** A question or a block reason, which the Lead's digest shows whole. */
export const AGENT_ASK_CHARS = 4_000;

/** Tool inputs with the same limits, so a worker on another Host is refused before it queues. */
export const AgentMessageText = Schema.NonEmptyString.check(
  Schema.isMaxLength(AGENT_MESSAGE_CHARS)
);

export const AgentAskText = Schema.NonEmptyString.check(Schema.isMaxLength(AGENT_ASK_CHARS));

const boundedText = (command: ConstellationCommand) => {
  if (Predicate.isTagged(command, "WorkerBlock"))
    return { what: "A block reason", text: command.reason, limit: AGENT_ASK_CHARS };

  if (Predicate.isTagged(command, "WorkerAsk"))
    return { what: "A question", text: command.question.text, limit: AGENT_ASK_CHARS };

  if (Predicate.isTagged(command, "WorkerMessage") || Predicate.isTagged(command, "Message"))
    return { what: "A message", text: command.text, limit: AGENT_MESSAGE_CHARS };

  return Predicate.isTagged(command, "Answer") && Predicate.isTagged(command.action, "Question")
    ? { what: "An answer", text: command.action.text, limit: AGENT_MESSAGE_CHARS }
    : null;
};

/** Refuses agent text that would fill the Turn it is delivered in; the user's is never capped. */
export const boundAgentText = (d: GraphDecision, command: ConstellationCommand) => {
  const bounded = d.ctx.binding.kind === "user" ? null : boundedText(command);

  if (bounded !== null && bounded.text.length > bounded.limit)
    d.reject(
      "E-TEXT-LENGTH",
      `${bounded.what} may hold at most ${bounded.limit} characters; this one has ${bounded.text.length}`,
      "Shorten it, and put long detail in a file on your branch that the text names."
    );
};

/** Text recorded before the limits, cut where it enters a Turn. */
export const clipText = (text: string, chars: number, pointer: string) =>
  text.length <= chars ? text : `${text.slice(0, chars)}… (cut by Polaris; ${pointer})`;
