/**
 * `/btw` is the Aside's Slash Command (ADR 0125): a prompt that starts with it is never a Turn,
 * whichever Client sent it, so the question can't reach the session's Harness.
 */
import { ASIDE_SLASH_COMMAND, type Command } from "@polaris/protocol";
import { Predicate } from "effect";

/** Product copy: why a Turn, Steer or queued Turn that starts with `/btw` is refused. */
export const ASIDE_NOT_A_TURN = `/${ASIDE_SLASH_COMMAND} asks an aside and is never sent to the agent. Ask it as an aside, or remove /${ASIDE_SLASH_COMMAND} to send this as a Turn.`;

const RESERVED = new RegExp(`^\\s*/${ASIDE_SLASH_COMMAND}(\\s|$)`);

/** Whether `text` is the Aside command: `/btw` alone or followed by a question. */
export const isAsideCommand = (text: string): boolean => RESERVED.test(text);

const promptOf = (command: Command): string | null => {
  if (Predicate.isTagged(command, "Steer")) return command.text;

  return Predicate.isTagged(command, "StartSession") ||
    Predicate.isTagged(command, "SendTurn") ||
    Predicate.isTagged(command, "EditQueuedTurn")
    ? command.prompt
    : null;
};

/** Why a command whose prompt is the Aside command is refused; null for every other. */
export const asideCommandRefusal = (command: Command): string | null => {
  const prompt = promptOf(command);

  return prompt !== null && isAsideCommand(prompt) ? ASIDE_NOT_A_TURN : null;
};
