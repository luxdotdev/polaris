import { type AttemptId, DomainEvent, type SessionId } from "@polaris/protocol";
import type { ReadModel } from "./model.ts";
import { patchTurn } from "./patch.ts";

export type TurnAttemptSource = (sessionId: SessionId) => AttemptId | null;

/** Only distinguish a fresh standalone Turn when past local usage could make it ambiguous. */
const previouslyAssigned = (model: ReadModel, id: SessionId): boolean => {
  const worker = model.sessions.get(id)?.session.worker;

  if (worker != null && worker.role !== "inspector") return false;
  let previous = false;

  for (const { graph } of model.constellations.values()) {
    for (const attempt of graph.attempts) {
      if (attempt.sessionId !== id) continue;

      if (attempt.state === "working" || attempt.state === "blocked") return false;
      previous = true;
    }
  }

  return previous;
};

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

  const record = model.sessions.get(turn.sessionId);

  if (record?.turns.some((t) => t.id === turn.id)) return event;

  if (attemptId === null && !previouslyAssigned(model, turn.sessionId)) return event;

  return DomainEvent.cases.TurnStarted.make({
    ...event,
    turn: patchTurn(turn, { workerAttemptId: attemptId }),
  });
};
