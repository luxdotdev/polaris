/**
 * Answers to workers' questions kept outside the rows (ENG-1681), as the Desktop App keeps them:
 * folding a row mid-send, or posture swapping its view, keeps the send, so no second one starts.
 */
import { type Kept, keptStore } from "../../duo/kept.ts";
import type { AnswerQuestion } from "./answer.ts";
import { askKey, beginAnswer, type Held, settleSend, startSend } from "./askState.ts";
import type { Ask } from "./model.ts";

/** What the user holds on each Task's question, by Host, Constellation and Task (`taskKey`). */
export const heldAnswers = keptStore<Held | null>();

/** What an answer to a question does; a refusal or a throw keeps the text. */
const answered = async (onAnswer: AnswerQuestion, ask: Ask, text: string) => {
  try {
    return await onAnswer(ask, text);
  } catch (failure) {
    return failure instanceof Error ? failure.message : String(failure);
  }
};

export const answering = (store: Kept<Held | null>) => {
  const get = (slot: string) => store.all().get(slot) ?? null;

  return {
    get,
    begin: (slot: string, ask: Ask) => store.set(slot, beginAnswer(ask)),
    type: (slot: string, text: string) => {
      const held = get(slot);

      if (held !== null) store.set(slot, { ...held, text });
    },
    drop: (slot: string) => store.set(slot, null),
    /** Sends the held answer once: a slot already sending or sent, or on a closed question, refuses. */
    send: async (slot: string, current: Ask | null, onAnswer: AnswerQuestion) => {
      const next = startSend(get(slot), current);

      if (next === null) return;
      store.set(slot, next);
      const error = await answered(onAnswer, next.ask, next.text);

      store.set(slot, settleSend(get(slot), askKey(next.ask), error));
    },
    /** The row folded: an answer delivered to a question since closed has nothing left to say. */
    folded: (slot: string, current: Ask | null) => {
      const held = get(slot);

      if (held?.step.kind === "sent" && (current === null || askKey(current) !== askKey(held.ask)))
        store.set(slot, null);
    },
  };
};
