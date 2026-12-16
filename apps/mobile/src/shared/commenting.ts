/**
 * Writing a Comment and sending Comments as a Turn (19-10): each Comment's post keyed by what it
 * is on, so a reply lands on its own target, and the send's failure kept with the batch it was for.
 */
import type { CommentAnchor } from "@polaris/protocol";
import { type ActionSnapshot, type ActionState, createActionStore } from "@polaris/view-state";
import { Data, Option } from "effect";
import { useSyncExternalStore } from "react";

/** What a new Comment is on: a message, or a diff thread it replies to. */
export interface CommentTarget {
  readonly anchor: CommentAnchor;
  /** The text the composer quotes. */
  readonly quote: string;
}

const posts = createActionStore<null, string>({
  defect: (cause) => (cause instanceof Error ? cause.message : "The Comment wasn't sent"),
});

/** A target's Comment by its anchor, never its quote: two messages may quote the same words. */
export const commentKeyOf = (scope: string, target: CommentTarget) =>
  `${scope}\u0000${JSON.stringify(target.anchor)}`;

/** The target once `sent`'s Comment was taken: closed only while it is still that one. */
export const targetAfter = (
  scope: string,
  now: CommentTarget | null,
  sent: string
): CommentTarget | null => (now !== null && commentKeyOf(scope, now) === sent ? null : now);

/**
 * Posts `target`'s Comment once at a time; once the Host took it, `clear` closes the composer if
 * it is still on this target, never on one started while this one was on its way.
 */
export const postComment = async (
  key: string,
  dispatch: () => Promise<string | null>,
  clear: (key: string) => void
) => {
  const outcome = await posts.run(key, async () => {
    const refused = await dispatch();

    return refused === null ? { ok: true, value: null } : { ok: false, error: refused };
  });

  if (Option.isSome(outcome) && outcome.value.ok) clear(key);
};

/** Editing after a refusal: the failure goes, as the text it was about changed. */
export const editedComment = (key: string) => void posts.reset(key);

export const commentPostOf = (key: string) => posts.get(key);

export const useCommentPost = (key: string) =>
  useSyncExternalStore(posts.subscribe, () => posts.get(key));

export type ComposerView = Data.TaggedEnum<{
  /** A Commenter who hasn't picked a message. */
  Picking: Record<never, never>;
  Writing: { readonly ready: boolean };
  Commenting: Record<never, never>;
  Refused: { readonly failure: string; readonly ready: boolean };
}>;

export const ComposerView = Data.taggedEnum<ComposerView>();

export interface ComposerInput {
  readonly targeted: boolean;
  readonly body: string;
  readonly post: ActionState;
  readonly failure: string | null;
}

export const composerViewOf = ({ targeted, body, post, failure }: ComposerInput): ComposerView => {
  if (!targeted) return ComposerView.Picking();

  if (post === "pending") return ComposerView.Commenting();
  const ready = body.trim() !== "";

  return post === "failed"
    ? ComposerView.Refused({ failure: failure ?? "", ready })
    : ComposerView.Writing({ ready });
};

export const composerInputOf = (
  targeted: boolean,
  body: string,
  post: ActionSnapshot<null, string>
): ComposerInput => ({
  targeted,
  body,
  post: post.value,
  failure: Option.getOrNull(post.context.error),
});

/** A send's refusal and the Comments it was for. */
export interface BatchFailure {
  readonly message: string;
  readonly ids: ReadonlyArray<string>;
}

const sends = createActionStore<null, BatchFailure>({
  defect: () => ({ message: "The Comments weren't sent", ids: [] }),
});

/** Sends `ids` as one Turn, once at a time per session. */
export const sendBatch = (
  key: string,
  ids: ReadonlyArray<string>,
  dispatch: () => Promise<string | null>
) =>
  sends.run(key, async () => {
    const refused = await dispatch();

    return refused === null
      ? { ok: true, value: null }
      : { ok: false, error: { message: refused, ids } };
  });

export const commentSendOf = (key: string) => sends.get(key);

export const useCommentSend = (key: string) =>
  useSyncExternalStore(sends.subscribe, () => sends.get(key));

export type SendBarView = Data.TaggedEnum<{
  Hidden: Record<never, never>;
  Ready: { readonly count: number };
  Sending: Record<never, never>;
  Failed: { readonly count: number; readonly failure: string };
}>;

export const SendBarView = Data.taggedEnum<SendBarView>();

export interface SendBarInput {
  /** The Comments waiting to be sent now. */
  readonly unsent: ReadonlyArray<string>;
  readonly send: ActionState;
  readonly failure: BatchFailure | null;
}

/** "Sending…" until the Host answers; a failure only while a Comment it was for still waits. */
export const sendBarOf = ({ unsent, send, failure }: SendBarInput): SendBarView => {
  if (send === "pending") return SendBarView.Sending();

  if (unsent.length === 0) return SendBarView.Hidden();
  const count = unsent.length;

  return send === "failed" && failure !== null && failure.ids.some((id) => unsent.includes(id))
    ? SendBarView.Failed({ count, failure: failure.message })
    : SendBarView.Ready({ count });
};

/** A test's teardown. */
export const clearCommenting = () => {
  posts.clear();
  sends.clear();
};
