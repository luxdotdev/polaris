/**
 * Unseen (CONTEXT.md; ADR 0140): an Agent Session whose Turn ended since the user last looked
 * at it on any Client. Not a Session State. These are the wire shapes only; the `Command` and
 * `DomainEvent` unions take them in with the decider and fold (ENG-1356).
 */
import { Schema } from "effect";
import { SessionId, Timestamp } from "./ids.ts";

/**
 * `MarkSessionSeen`: a Client reports an intentional visit (the session stayed in view about
 * 5 seconds). Seeing a session that is already seen is a no-op.
 */
export const MarkSessionSeenFields = { sessionId: SessionId } as const;

export const MarkSessionSeen = Schema.TaggedStruct("MarkSessionSeen", MarkSessionSeenFields);

export type MarkSessionSeen = typeof MarkSessionSeen.Type;

/**
 * `SessionSeenChanged`: `unseenSince` is when the Turn that made the session Unseen ended
 * (Idle, Failed or Limited), or null once a Client marked it seen.
 */
export const SessionSeenChangedFields = {
  sessionId: SessionId,
  unseenSince: Schema.NullOr(Timestamp),
} as const;

export const SessionSeenChanged = Schema.TaggedStruct(
  "SessionSeenChanged",
  SessionSeenChangedFields
);

export type SessionSeenChanged = typeof SessionSeenChanged.Type;
