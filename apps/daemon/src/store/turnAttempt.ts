import { type AttemptId, DomainEvent, type SessionId } from "@polaris/protocol";
import type { ReadModel } from "./model.ts";
import { withTurnAttempt } from "./patch.ts";

export type TurnAttemptSource = (sessionId: SessionId, model: ReadModel) => AttemptId | null;

/** Stamp a fresh Turn at commit. Continue reopens the same Turn, including a legacy unstamped one. */
export const bindTurnAttempt = (
  model: ReadModel,
  event: DomainEvent,
  attemptOf: TurnAttemptSource
): DomainEvent => {
  if (!DomainEvent.guards.TurnStarted(event)) return event;
  const { turn } = event;
  const prior = model.sessions.get(turn.sessionId)?.turns.find((t) => t.id === turn.id);
  const owner = prior === undefined ? attemptOf(turn.sessionId, model) : prior.workerAttemptId;

  return DomainEvent.cases.TurnStarted.make({ ...event, turn: withTurnAttempt(turn, owner) });
};
