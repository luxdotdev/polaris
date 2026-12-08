import { type AttemptId, DomainEvent, type SessionId } from "@polaris/protocol";
import type { ReadModel } from "./model.ts";
import { patchTurn } from "./patch.ts";

export type TurnAttemptSource = (sessionId: SessionId) => AttemptId | null;

/** A new Turn keeps its Attempt even if admission is retired before the Harness reports its end. */
export const bindTurnAttempt = (
  model: ReadModel,
  event: DomainEvent,
  attemptOf: TurnAttemptSource
): DomainEvent => {
  if (!DomainEvent.guards.TurnStarted(event) || event.turn.workerAttemptId !== undefined)
    return event;
  const { turn } = event;
  const attemptId = attemptOf(turn.sessionId);

  if (attemptId === null || model.sessions.get(turn.sessionId)?.turns.some((t) => t.id === turn.id))
    return event;

  return DomainEvent.cases.TurnStarted.make({
    ...event,
    turn: patchTurn(turn, { workerAttemptId: attemptId }),
  });
};
