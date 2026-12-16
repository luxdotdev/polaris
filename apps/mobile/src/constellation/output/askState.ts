/**
 * A row's answer to a worker's question, held by the question's identity (Attempt and question
 * ids), never by its place on the row: a draft, a send in flight and "Answered." stay with the
 * question they were for, and a question that closes under them says so instead of moving on.
 */
import type { Ask } from "./model.ts";

export type AskStep =
  | { readonly kind: "typing"; readonly error: string | null }
  | { readonly kind: "sending" }
  | { readonly kind: "sent" };

/** The question the user is answering, what they typed, and how far it got. */
export interface Held {
  readonly ask: Ask;
  readonly text: string;
  readonly step: AskStep;
}

export const askKey = (ask: Pick<Ask, "attemptId" | "questionId">): string =>
  `${ask.attemptId}/${ask.questionId}`;

const same = (a: Pick<Ask, "attemptId" | "questionId"> | null, b: Ask | null) =>
  a !== null && b !== null && askKey(a) === askKey(b);

export const ANSWERED = "Answered.";

export const ANSWERED_ELSEWHERE = "Answered elsewhere. Your answer wasn't sent.";

/** A held question that is no longer the live one, and what became of the user's answer. */
export interface ClosedAsk {
  readonly ask: Ask;
  readonly note: string;
  /** Still waiting on the Host's reply, so it can't be dismissed yet. */
  readonly waiting: boolean;
}

export interface AskSlotView {
  readonly closed: ClosedAsk | null;
  /** The live question, with the user's answer when it is for this question. */
  readonly live: { readonly ask: Ask; readonly held: Held | null } | null;
}

const closedNote = (step: AskStep): string => {
  if (step.kind === "sent") return ANSWERED;

  return step.kind === "sending" ? "Sending…" : ANSWERED_ELSEWHERE;
};

export const askSlotView = (held: Held | null, current: Ask | null): AskSlotView => {
  const mine = held !== null && same(held.ask, current);

  return {
    closed:
      held === null || mine
        ? null
        : { ask: held.ask, note: closedNote(held.step), waiting: held.step.kind === "sending" },
    live: current === null ? null : { ask: current, held: mine ? held : null },
  };
};

export const beginAnswer = (current: Ask): Held => ({
  ask: current,
  text: "",
  step: { kind: "typing", error: null },
});

/** What to send, only while the held question is still the live one; null refuses. */
export const startSend = (held: Held | null, current: Ask | null): Held | null =>
  held === null ||
  !same(held.ask, current) ||
  held.text.trim() === "" ||
  held.step.kind !== "typing"
    ? null
    : { ...held, step: { kind: "sending" } };

/** The Host's reply lands on the question it was for; a newer held question is left alone. */
export const settleSend = (held: Held | null, key: string, error: string | null): Held | null => {
  if (held === null || askKey(held.ask) !== key || held.step.kind !== "sending") return held;

  return { ...held, step: error === null ? { kind: "sent" } : { kind: "typing", error } };
};
