/**
 * An Agent Session's feedback actions (01-8), kept outside the rows and the card: posting a
 * draft as a Comment, and sending the batch through `sends.ts`, the one owner of a send in flight.
 */
import { type ActionSnapshot, createActionStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import type { Draft } from "../model/feedback.ts";
import { removeFeedback } from "./actions.ts";
import { clearSends } from "./sends.ts";
import { addComment } from "./session.ts";

export { type SendSnapshot, useBatchSend } from "./sends.ts";

const posts = createActionStore<null, string>({ defect: (cause) => String(cause) });

const postKey = (subjectKey: string, draftId: string) => `${subjectKey}\u0000${draftId}`;

export type PostSnapshot = ActionSnapshot<null, string>;

export const useDraftPost = (subjectKey: string, draftId: string): PostSnapshot => {
  const key = postKey(subjectKey, draftId);

  return useSyncExternalStore(posts.subscribe, () => posts.get(key));
};

/** Where a draft posts: its lines, on the session's latest Turn. */
export interface PostTo {
  readonly hostKey: string;
  readonly sessionId: string;
  readonly turnId: string;
}

/** "Comment": posts the draft as the session's Comment once; it leaves the batch once posted. */
export const postDraft = (subjectKey: string, to: PostTo, draft: Draft) => {
  const key = postKey(subjectKey, draft.id);

  return posts.run(key, async () => {
    const { path, lines, code } = draft;
    const { start, end, side } = lines;
    const at = { kind: "lines" as const, turnId: to.turnId, path, side, start, end, code };
    const done = await addComment(to.hostKey, to.sessionId, at, draft.note);

    if (!done.ok) return { ok: false, error: done.message };
    removeFeedback(subjectKey, draft.id);

    return { ok: true, value: null };
  });
};

/** The row is gone: its post's record goes too (one in flight keeps its reply). */
export const forgetDraftPost = (subjectKey: string, draftId: string) =>
  posts.forgetSettled((key) => key === postKey(subjectKey, draftId));

/** A test's teardown. */
export const clearFeedbackActions = () => {
  posts.clear();
  clearSends();
};
