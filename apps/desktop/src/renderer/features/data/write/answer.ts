/**
 * A write approval's answer (Run or Deny), one per request: held outside any card so a remounted
 * card still shows it sending, and decided with the Daemon's outcome into one card view (04-1).
 */
import type { ApprovalDecision, ApprovalRequest } from "@polaris/protocol";
import { type ActionState, createActionStore } from "@polaris/view-state";
import { Data, Option } from "effect";
import { useSyncExternalStore } from "react";
import type { WriteOutcome } from "../../../store/sessionModel.ts";
import { decide } from "../../needs-you/respond.ts";
import { isDenyShown } from "./deny.ts";

/** Why an answer didn't reach the Daemon: it refused (already toasted) or the send threw. */
export type AnswerError = "refused" | "rejected";

export const answers = createActionStore<WriteOutcome, AnswerError>({ defect: () => "rejected" });

/** Which answer each key last sent, so the card says Running or Denying while it is in flight. */
const sentAs = new Map<string, WriteOutcome["kind"]>();

/** Sends `decision` unless an answer for `key` is in flight; `as` is what the card shows once sent. */
export const answerWrite = (
  key: string,
  target: { readonly hostKey: string; readonly request: ApprovalRequest },
  decision: ApprovalDecision,
  as: WriteOutcome
) => {
  // Recorded before the submit notifies the card, and never over an answer still in flight.
  if (answers.get(key).value !== "pending") sentAs.set(key, as.kind);

  return answers.run(key, async () =>
    (await decide({ ...target, sessionId: target.request.sessionId }, decision))
      ? { ok: true as const, value: as }
      : { ok: false as const, error: "refused" as const }
  );
};

/** The Daemon's outcome landed: the answer and which one it was go with the request. */
export const forgetAnswer = (key: string) => {
  sentAs.delete(key);
  answers.forget(key);
};

/**
 * Requests that left pending with no card shown to do it: their answers go, a Deny's reason with
 * them (V-393). One in flight stays until its reply; a mounted card keeps its own until the outcome.
 */
export const forgetLeftAnswers = (pending: ReadonlySet<string>) => {
  for (const key of sentAs.keys())
    if (!pending.has(key) && !isDenyShown(key) && answers.get(key).value !== "pending")
      forgetAnswer(key);
};

/** The answer in flight for `key`: Run, Deny, or none. */
export const sendingOf = (key: string, answer: ActionState): Sending => {
  if (answer !== "pending") return null;

  return sentAs.get(key) === "denied" ? "deny" : "run";
};

export type Sending = "run" | "deny" | null;

export const useAnswer = (key: string) =>
  useSyncExternalStore(answers.subscribe, () => answers.get(key));

export type CardView = Data.TaggedEnum<{
  /** The Daemon's outcome, or this device's answer it accepted. */
  Settled: { readonly outcome: WriteOutcome };
  /** Run and Deny, or the Deny reason when open; nothing is in flight. */
  Asking: { readonly denyOpen: boolean };
  /** An answer is in flight, Run or Deny with its reason; nothing more may be sent. */
  Sending: { readonly answer: "run" | "deny" };
}>;

export const CardView = Data.taggedEnum<CardView>();

export interface CardInput {
  /** The Daemon's word; null while the request is open. */
  readonly outcome: WriteOutcome | null;
  readonly answer: ActionState;
  /** The accepted answer, set only once `answer` is done. */
  readonly sent: WriteOutcome | null;
  /** Which answer is in flight (`sendingOf`). */
  readonly sending: Sending;
  readonly denyOpen: boolean;
}

export const cardViewOf = ({ outcome, answer, sent, sending, denyOpen }: CardInput): CardView => {
  if (outcome !== null) return CardView.Settled({ outcome });

  if (answer === "done" && sent !== null) return CardView.Settled({ outcome: sent });

  if (answer !== "pending") return CardView.Asking({ denyOpen });

  return CardView.Sending({ answer: sending ?? "run" });
};

export const sentOf = (snapshot: ReturnType<typeof answers.get>): WriteOutcome | null =>
  snapshot.value === "done" ? Option.getOrNull(snapshot.context.value) : null;
