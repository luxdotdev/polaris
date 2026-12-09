/**
 * Unseen (CONTEXT.md, ADR 0140): folded from the log, never a Session State. A Turn ending makes
 * its session Unseen; `SessionSeenChanged` (a Client's `MarkSessionSeen`) clears it.
 */
import type { SessionId, Turn } from "@polaris/protocol";
import type { ReadModel } from "./model.ts";

/** A Turn that ended leaves its session Unseen since it ended; idle compaction's leaves it be. */
export const unseenAfter = (turn: Turn, at: string): string | undefined =>
  turn.status === "working" || turn.idleCompaction === true ? undefined : (turn.endedAt ?? at);

/** Sets Unseen alone: seeing a session doesn't touch `updatedAt`, so no list reorders. */
export const markSeen = (
  model: ReadModel,
  sessionId: SessionId,
  unseenSince: string | null
): ReadModel => {
  const record = model.sessions.get(sessionId);
  const next = unseenSince ?? undefined;

  if (record === undefined || record.unseenSince === next) return model;
  const sessions = new Map(model.sessions);

  sessions.set(sessionId, { ...record, unseenSince: next });

  return { ...model, sessions };
};
