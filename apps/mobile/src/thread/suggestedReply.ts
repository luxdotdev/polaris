/**
 * The Suggested Reply the thread offers as a chip (DESIGN.md, Mobile App, Composer), by the
 * Desktop App's rules: only while the session is Idle and the field empty, for its latest Turn.
 */
import type { SessionState, SuggestedReply } from "@polaris/protocol";

export interface OfferedReply {
  /** The Turn it follows; a dismissal holds for this Turn only. */
  readonly turnId: string;
  readonly text: string;
}

export interface OfferedReplyInput {
  readonly state: SessionState;
  readonly reply: SuggestedReply | null | undefined;
  readonly latestTurnId: string | null;
  /** The composer's text. */
  readonly text: string;
  /** The Turn whose reply was used or typed over. */
  readonly gone: string | null;
  /** The composer sends a Turn: not blocked, and not a Comment's. */
  readonly sends: boolean;
}

export const offeredReply = (input: OfferedReplyInput): OfferedReply | null => {
  const { reply } = input;

  if (input.state !== "idle" || !input.sends || input.text !== "" || reply == null) return null;

  if (reply.turnId !== input.latestTurnId || reply.turnId === input.gone) return null;
  const text = reply.text.trim();

  return text === "" ? null : { turnId: reply.turnId, text };
};

/** Said once to screen readers when the reply appears. */
export const replyAnnouncement = (text: string) => `Suggested reply: ${text}`;
