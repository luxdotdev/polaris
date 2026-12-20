/**
 * The one owner of a feedback send in flight, per subject (01-8): the card's Send, Send now and a
 * worker's send-back or steer all go through it, so a second send while one is out does nothing.
 */
import { type ActionSnapshot, createActionStore } from "@polaris/view-state";
import { Option } from "effect";
import { useSyncExternalStore } from "react";
import type { DraftBatch } from "../model/feedback.ts";
import type { BatchRefusal } from "../model/feedbackCard.ts";
import { batchOf, setBatch } from "./store.ts";

export type SendDone = { readonly ok: true } | { readonly ok: false; readonly message: string };

/** What a second send answers while the first is still out. */
export const SEND_IN_FLIGHT = "Your feedback is already on its way";

const sends = createActionStore<null, BatchRefusal>({
  defect: (cause) => ({ message: String(cause), drafts: [], note: "" }),
});

export type SendSnapshot = ActionSnapshot<null, BatchRefusal>;

export const useBatchSend = (subjectKey: string): SendSnapshot =>
  useSyncExternalStore(sends.subscribe, () => sends.get(subjectKey));

/** A send for this subject is out: Send now waits rather than take the composer. */
export const sendInFlight = (subjectKey: string) => sends.get(subjectKey).value === "pending";

/** Once the Host has them, the sent drafts leave the batch; drafts added since stay. */
const clearSent = (subjectKey: string, sent: DraftBatch) => {
  const ids = new Set(sent.comments.map((c) => c.id));
  const now = batchOf(subjectKey);

  setBatch(subjectKey, {
    message: sent.message.trim() !== "" && now.message === sent.message ? "" : now.message,
    comments: now.comments.filter((c) => !ids.has(c.id)),
  });
};

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Sends the batch as it is now, once per subject at a time; once it lands, only that part clears. */
export const sendUnsent = async (
  subjectKey: string,
  deliver: (batch: DraftBatch) => Promise<SendDone>
): Promise<SendDone> => {
  const result = await sends.run(subjectKey, async () => {
    const batch = batchOf(subjectKey);

    const done = await deliver(batch).catch((cause: unknown): SendDone => ({
      ok: false,
      message: messageOf(cause),
    }));

    if (done.ok) {
      clearSent(subjectKey, batch);

      return { ok: true, value: null };
    }

    const drafts = batch.comments.map((c) => c.id);

    return { ok: false, error: { message: done.message, drafts, note: batch.message } };
  });

  return Option.match(result, {
    onNone: (): SendDone => ({ ok: false, message: SEND_IN_FLIGHT }),
    onSome: (outcome): SendDone =>
      outcome.ok ? { ok: true } : { ok: false, message: outcome.error.message },
  });
};

/** A test's teardown. */
export const clearSends = () => sends.clear();
