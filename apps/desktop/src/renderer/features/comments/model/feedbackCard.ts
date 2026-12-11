/**
 * "Feedback for turn N" (01-8) as one view: hidden, or the card with its send in flight and
 * the refusal of a send whose batch is still here.
 */
import { Data } from "effect";
import type { DraftBatch } from "./feedback.ts";

/** A refused send, with what it tried: the error belongs to that batch only. */
export interface BatchRefusal {
  readonly message: string;
  /** The ids of the drafts it carried. */
  readonly drafts: ReadonlyArray<string>;
  /** The message it carried, "" for none. */
  readonly note: string;
}

export type FeedbackCardView = Data.TaggedEnum<{
  Hidden: Record<never, never>;
  Card: {
    readonly sending: boolean;
    /** The refusal, while some of what it tried is still in the batch. */
    readonly error: string | null;
    readonly canSend: boolean;
  };
}>;

export const FeedbackCardView = Data.taggedEnum<FeedbackCardView>();

export interface FeedbackCardInput {
  readonly batch: DraftBatch;
  /** The send's action state, and its refusal when failed. */
  readonly send: "idle" | "pending" | "done" | "failed";
  readonly refusal: BatchRefusal | null;
  /** The composer is open on this subject: the card shows to take what it adds. */
  readonly drafting: boolean;
}

/** Some of what the refused send tried is still waiting: a batch emptied or sent since isn't it. */
const stillHere = (refusal: BatchRefusal, batch: DraftBatch) =>
  refusal.drafts.some((id) => batch.comments.some((c) => c.id === id)) ||
  (refusal.note.trim() !== "" && batch.message === refusal.note);

export const feedbackCardOf = ({
  batch,
  send,
  refusal,
  drafting,
}: FeedbackCardInput): FeedbackCardView => {
  const empty = batch.comments.length === 0 && batch.message.trim() === "";
  const sending = send === "pending";

  if (empty && batch.message === "" && !drafting && !sending) return FeedbackCardView.Hidden();

  const error =
    send === "failed" && refusal !== null && stillHere(refusal, batch) ? refusal.message : null;

  return FeedbackCardView.Card({ sending, error, canSend: !empty && !sending });
};
