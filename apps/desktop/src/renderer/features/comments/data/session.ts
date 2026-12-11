/**
 * An Agent Session's Comments as commands (ADR 0113): the draft being written on this device
 * (one per session, private until posted), posting it, resolving, and sending Comments as a Turn.
 */
import { CommentAnchor, CommentId, type SessionId, type TurnId } from "@polaris/protocol";
import { type ActionSnapshot, createActionStore, createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { Commands } from "../../../commands.ts";
import { sessionKey } from "../../../store/store.ts";
import { dispatch, refusalText } from "../../session/dispatch.ts";
import { draftMachine } from "../model/draft.ts";
import { answerOf, type Done } from "./actions.ts";
import type { ReplyRefusal } from "../model/session.ts";

/** Where the owner's draft is: a message's text or a file's lines. */
export type DraftAnchor =
  | {
      readonly kind: "message";
      readonly turnId: string;
      readonly messageId: string;
      readonly start: number;
      readonly end: number;
      readonly quote: string;
    }
  | {
      readonly kind: "lines";
      readonly turnId: string;
      readonly path: string;
      readonly side: "new" | "old";
      readonly start: number;
      readonly end: number;
      readonly code: string;
    };

export interface CommentDraft {
  readonly anchor: DraftAnchor;
  readonly text: string;
  /** Posting: it can't be edited, moved or discarded until the Host answers. */
  readonly busy: boolean;
  readonly error: string | null;
}

const drafts = createMachineStore(draftMachine<DraftAnchor, Record<never, never>>({}));

type Snapshot = ReturnType<typeof drafts.get>;

/** One view object per snapshot, so a hook reading it sees the same value until the draft moves. */
const views = new WeakMap<Snapshot, CommentDraft>();

const draftView = (snapshot: Snapshot): CommentDraft | undefined => {
  const { anchor, text, error } = snapshot.context;

  if (snapshot.value === "closed" || anchor === null) return undefined;
  const cached = views.get(snapshot);

  if (cached !== undefined) return cached;
  const view = { anchor, text, busy: snapshot.value === "sending", error };

  views.set(snapshot, view);

  return view;
};

export const useCommentDraft = (hostKey: string, sessionId: string): CommentDraft | undefined => {
  const key = sessionKey(hostKey, sessionId);

  return useSyncExternalStore(drafts.subscribe, () => draftView(drafts.get(key)));
};

/** The draft as it is now, outside React. */
export const commentDraftOf = (hostKey: string, sessionId: string): CommentDraft | undefined =>
  draftView(drafts.get(sessionKey(hostKey, sessionId)));

/** Opens the draft at `anchor`; one already open moves there with its text, one posting stays. */
export const openCommentDraft = (hostKey: string, sessionId: string, anchor: DraftAnchor) =>
  drafts.send(sessionKey(hostKey, sessionId), { type: "open", anchor });

/** Ignored while posting, so what lands is what was posted. */
export const editCommentDraft = (hostKey: string, sessionId: string, text: string) =>
  drafts.send(sessionKey(hostKey, sessionId), { type: "edit", text });

/** Ignored while posting, so a refusal still has its draft. */
export const discardCommentDraft = (hostKey: string, sessionId: string) =>
  drafts.send(sessionKey(hostKey, sessionId), { type: "close" });

const anchorOf = (anchor: DraftAnchor): CommentAnchor =>
  anchor.kind === "message"
    ? CommentAnchor.cases.MessageText.make({
        // SAFETY: the anchor was taken from a Turn this session's feed sent.
        turnId: anchor.turnId as TurnId,
        messageId: anchor.messageId,
        start: anchor.start,
        end: anchor.end,
        quote: anchor.quote,
      })
    : CommentAnchor.cases.DiffLines.make({
        // SAFETY: as above, the Turn whose diff the lines are in.
        turnId: anchor.turnId as TurnId,
        path: anchor.path,
        side: anchor.side,
        start: anchor.start,
        end: anchor.end,
        code: anchor.code,
      });

const sent = (result: Awaited<ReturnType<typeof dispatch>>, hostKey: string): Done =>
  result.ok ? { ok: true } : { ok: false, message: refusalText(result.error, hostKey) };

/** Adds a Comment at `anchor` (a reply is a Comment on the same lines or text). */
export const addComment = async (
  hostKey: string,
  sessionId: string,
  anchor: DraftAnchor,
  body: string
): Promise<Done> =>
  sent(
    await dispatch(
      hostKey,
      Commands.AddComment({
        // SAFETY: the open session's id, from the Host.
        sessionId: sessionId as SessionId,
        commentId: CommentId.make(crypto.randomUUID()),
        anchor: anchorOf(anchor),
        body: body.trim(),
      })
    ),
    hostKey
  );

/** "Comment": posts the draft once; it stays open with the Host's reason if refused. */
export const postCommentDraft = async (hostKey: string, sessionId: string): Promise<Done> => {
  const key = sessionKey(hostKey, sessionId);
  const { anchor, text } = drafts.get(key).context;

  if (anchor === null || !drafts.send(key, { type: "send" }))
    return { ok: false, message: "Write a comment first" };
  const done = await answerOf(() => addComment(hostKey, sessionId, anchor, text));

  drafts.send(key, done.ok ? { type: "succeed" } : { type: "fail", message: done.message });

  return done;
};

export const setCommentResolved = async (
  hostKey: string,
  sessionId: string,
  commentId: string,
  resolved: boolean
): Promise<Done> => {
  // SAFETY: both ids come from the session's own feed.
  const ids = { sessionId: sessionId as SessionId, commentId: commentId as CommentId };

  return sent(
    await dispatch(hostKey, resolved ? Commands.ResolveComment(ids) : Commands.ReopenComment(ids)),
    hostKey
  );
};

/** Sends the chosen Comments as one Turn, in this order; each keeps its author. */
export const sendComments = async (
  hostKey: string,
  sessionId: string,
  commentIds: ReadonlyArray<string>
): Promise<Done> =>
  sent(
    await dispatch(
      hostKey,
      Commands.SendFeedback({
        // SAFETY: the open session's id and its Comments' ids, from the Host.
        sessionId: sessionId as SessionId,
        feedback: { message: null, comments: [] },
        attachments: [],
        // SAFETY: each id is a Comment of this session, from its feed.
        commentIds: commentIds.map((id) => id as CommentId),
      })
    ),
    hostKey
  );

/** A refused "Send as turn", with the Comments it tried: the error is theirs alone. */
export interface SendRefusal {
  readonly message: string;
  readonly ids: ReadonlyArray<string>;
}

const turnSends = createActionStore<null, SendRefusal>({
  defect: (cause) => ({ message: String(cause), ids: [] }),
});

const replies = createActionStore<null, ReplyRefusal>({
  defect: (cause) => ({ message: String(cause), seen: null }),
});

export type TurnSendSnapshot = ActionSnapshot<null, SendRefusal>;

export type ReplySnapshot = ActionSnapshot<null, ReplyRefusal>;

export const useTurnSend = (hostKey: string, sessionId: string): TurnSendSnapshot => {
  const key = sessionKey(hostKey, sessionId);

  return useSyncExternalStore(turnSends.subscribe, () => turnSends.get(key));
};

/** "Send as turn", once at a time per session. */
export const sendCommentsOnce = (hostKey: string, sessionId: string, ids: ReadonlyArray<string>) =>
  turnSends.run(sessionKey(hostKey, sessionId), async () => {
    const done = await sendComments(hostKey, sessionId, ids);

    return done.ok
      ? { ok: true, value: null }
      : { ok: false, error: { message: done.message, ids } };
  });

/** Every reply field on one thread shares its reply: one at a time, and the last answer shows. */
const replyKey = (hostKey: string, sessionId: string, anchor: DraftAnchor) =>
  `${sessionKey(hostKey, sessionId)}\u0000${JSON.stringify(anchor)}`;

export const useReply = (
  hostKey: string,
  sessionId: string,
  anchor: DraftAnchor
): ReplySnapshot => {
  const key = replyKey(hostKey, sessionId, anchor);

  return useSyncExternalStore(replies.subscribe, () => replies.get(key));
};

/** Replies on the thread at `anchor`, `seen` Comments long; `None` while another reply is out. */
export const sendReply = (
  hostKey: string,
  sessionId: string,
  anchor: DraftAnchor,
  body: string,
  seen: number
) =>
  replies.run(replyKey(hostKey, sessionId, anchor), async () => {
    const done = await answerOf(() => addComment(hostKey, sessionId, anchor, body));

    return done.ok
      ? { ok: true, value: null }
      : { ok: false, error: { message: done.message, seen } };
  });

/** The reply's refusal is dismissed (its text was edited). */
export const dismissReplyRefusal = (hostKey: string, sessionId: string, anchor: DraftAnchor) =>
  replies.reset(replyKey(hostKey, sessionId, anchor));

/** A test's teardown. */
export const clearCommentDrafts = () => {
  drafts.clear();
  turnSends.clear();
  replies.clear();
};
