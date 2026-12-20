/** Send back from Review (18-6): the Turn's reply in the bar, through its machine and its slot. */
import { useCallback, useSyncExternalStore } from "react";
import { sendBackCommand } from "../actions.ts";
import type { AcceptState } from "../model.ts";
import { type ReplyAction, replies, type ReplyView, replyViewOf } from "../reply.ts";
import { reviewSlot } from "../submissions.ts";
import type { ReviewSubmit } from "../useSubmissions.ts";

export const useSendBack = (
  submit: ReviewSubmit["submit"],
  sessionId: string,
  turnId: string | null,
  accept: AcceptState["kind"]
) => {
  const key = turnId === null ? null : reviewSlot.sendBack(sessionId, turnId);
  const snapshot = useSyncExternalStore(replies.subscribe, () => replies.get(key ?? ""));

  const onReply = useCallback(
    (action: ReplyAction) => {
      if (key === null) return;
      replies.act(key, action, (text) =>
        submit(key, text.trim(), () => sendBackCommand(sessionId, text))
      );
    },
    [key, submit, sessionId]
  );

  const reply: ReplyView = replyViewOf(snapshot, accept);

  return { reply, onReply };
};
