/**
 * The Reviewer's answer to a follow-up, read from its session: it replies with one fenced
 * JSON document (ENG-222) whose `answer` is Markdown; its findings reach the summary on
 * their own. Prose outside the document is shown only when there is no document.
 */
import { type FencedBlock, fencedBlocks, type SessionState } from "@polaris/protocol";
import { Match, Option, Schema } from "effect";

const Reply = Schema.fromJsonString(
  Schema.Struct({ answer: Schema.optional(Schema.NullOr(Schema.String)) })
);

const decodeReply = Schema.decodeUnknownOption(Reply);

const isDocument = (block: FencedBlock) => block.lang === "json" || block.lang === "";

export type Answer =
  | { readonly kind: "thinking" }
  | { readonly kind: "answered"; readonly text: string }
  | { readonly kind: "failed"; readonly text: string };

/** The answer in an assistant message, or null when it holds no reply document. */
export const answerIn = (message: string): string | null => {
  for (const block of fencedBlocks(message).filter(isDocument).toReversed()) {
    const reply = decodeReply(block.body);

    if (Option.isSome(reply)) return reply.value.answer ?? "";
  }

  return null;
};

export interface TurnSnapshot {
  readonly status: "working" | "completed" | "interrupted" | "failed";
  /** The Turn's assistant messages in order, finished or streaming. */
  readonly messages: ReadonlyArray<string>;
}

const prose = (messages: ReadonlyArray<string>) =>
  messages
    .flatMap((m) => {
      const documents = fencedBlocks(m).filter(isDocument).toReversed();
      const text = documents.reduce((t, b) => t.slice(0, b.start) + t.slice(b.end), m).trim();

      return text === "" ? [] : [text];
    })
    .join("\n\n");

export const answerOf = (turn: TurnSnapshot | null): Answer => {
  if (turn === null || turn.status === "working") return { kind: "thinking" };

  const answer = turn.messages
    .toReversed()
    .map(answerIn)
    .find((a) => a !== null);

  if (answer !== undefined && answer !== null && answer.trim() !== "") {
    return { kind: "answered", text: answer.trim() };
  }

  const text = prose(turn.messages);

  if (turn.status === "completed") {
    return { kind: "answered", text: text === "" ? "No answer; the review is unchanged." : text };
  }

  return {
    kind: "failed",
    text:
      turn.status === "interrupted" ? "The reviewer was stopped." : "The reviewer couldn’t answer.",
  };
};

/** Shown when the Reviewer's session is loaded and at rest, yet holds no such Turn. */
export const MISSING_ANSWER = "Couldn’t find the reviewer’s answer in its session.";

/** Whether the asked Turn may still reach the feed: the session is starting, mid-Turn or paused. */
export const turnMayArrive = (state: SessionState): boolean =>
  Match.value(state).pipe(
    Match.withReturnType<boolean>(),
    Match.whenOr("starting", "working", "needs-you", "in-terminal", () => true),
    Match.whenOr("idle", "dormant", "failed", "limited", "archived", () => false),
    Match.exhaustive
  );

export interface AskedInput {
  /** The asked Turn, once the feed holds it. */
  readonly turn: TurnSnapshot | null;
  /** The session's feed has caught up with the Host. */
  readonly synchronized: boolean;
  /** Null until the session itself is known. */
  readonly state: SessionState | null;
}

/** The answer to a sent ask: missing only once a caught-up session can no longer produce it. */
export const askedAnswerOf = ({ turn, synchronized, state }: AskedInput): Answer => {
  if (turn !== null) return answerOf(turn);

  const settled = synchronized && state !== null && !turnMayArrive(state);

  return settled ? { kind: "failed", text: MISSING_ANSWER } : answerOf(null);
};
