import type { SessionId, TurnId } from "@polaris/protocol";

const PAGE_LENGTH = 15_000;

export const readReplyCall = (session: SessionId, turn: TurnId, replyOffset: number) =>
  `read_history { session: ${JSON.stringify(session)}, turn: ${JSON.stringify(turn)}, replyOffset: ${replyOffset} }`;

/** Do not split a surrogate pair where one page ends and the next starts. */
export const replySlice = (text: string, start: number, length: number) => {
  const end = start + length;
  const next = text.charCodeAt(end);

  return text.slice(start, next >= 0xdc00 && next <= 0xdfff ? Math.max(start, end - 1) : end);
};

export const replyPage = (session: SessionId, turn: TurnId, reply: string, offset: number) => {
  if (reply === "") return "This Turn has no final assistant reply.";

  if (offset >= reply.length)
    return `No reply text at offset ${offset}; the reply has ${reply.length} characters.`;
  const text = replySlice(reply, offset, PAGE_LENGTH);
  const next = offset + text.length;

  const more =
    next < reply.length ? `\n\nContinue with ${readReplyCall(session, turn, next)}.` : "";

  return `Final reply, characters ${offset + 1}–${next} of ${reply.length}:\n\n${text}${more}`;
};
