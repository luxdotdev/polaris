import type { AttemptId, SessionId } from "@polaris/protocol";
import { resolveTurnOwner } from "../constellation/liveness/turnOwner.ts";
import { lastTurn, type ReadModel } from "../store/model.ts";

/**
 * Why Retry can't send a worker's last Turn again, or null when it can: its prompt is an Attempt's
 * assignment, delivered only while that Attempt is the session's current one (ENG-1768).
 */
export const endedAssignment = (
  model: ReadModel,
  sessionId: SessionId,
  current: AttemptId | null | undefined
): string | null => {
  const record = model.sessions.get(sessionId);
  const turn = record === undefined ? undefined : lastTurn(record);

  if (turn?.status !== "failed") return null;
  const owner = resolveTurnOwner(turn);

  return owner.kind === "attempt" && owner.attemptId !== current
    ? "This Turn's Attempt has ended, so its assignment isn't sent again. Dispatch the Task again, or send this session a new message."
    : null;
};
