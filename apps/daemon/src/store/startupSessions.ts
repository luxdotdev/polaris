import {
  DomainEvent,
  type Attempt,
  type Constellation,
  type ConstellationId,
  type HostId,
  type SessionId,
  type TurnId,
} from "@polaris/protocol";
import type { ReadModel } from "./model.ts";

/** Only internal startup waiters receive graph lifecycle changes on the affected Session. */
export const startupSessions = (event: DomainEvent, model: ReadModel): ReadonlyArray<SessionId> => {
  if (
    !DomainEvent.isAnyOf([
      "AttemptStarted",
      "AttemptBlocked",
      "AttemptUnblocked",
      "AttemptSettled",
      "AttemptClaimed",
      "AttemptAccepted",
      "AttemptRejected",
      "AttemptStale",
      "AttemptFresh",
      "TaskCanceled",
      "ConstellationStateChanged",
    ])(event)
  )
    return [];
  const graph = model.constellations.get(event.constellationId)?.graph;

  if (graph === undefined) return [];

  if ("attempt" in event) return [event.attempt.sessionId];

  if ("attemptId" in event)
    return graph.attempts.flatMap((a) => (a.id === event.attemptId ? [a.sessionId] : []));

  return graph.attempts.map((a) => a.sessionId);
};

export const currentGraphAssignment = (
  graph: Constellation,
  sessionId: SessionId,
  hostId: HostId
) => {
  if (graph.state === "completed" || graph.state === "archived") return null;
  const attempt = graph.attempts.findLast((a) => a.sessionId === sessionId);

  if (
    !attempt ||
    attempt.hostId !== hostId ||
    (attempt.state !== "working" && attempt.state !== "blocked")
  )
    return null;

  return graph.attempts.findLast((a) => a.taskId === attempt.taskId)?.id === attempt.id
    ? attempt
    : null;
};

/** Only the latest, still working or blocked Attempt can own new Turns on this Host. */
export const currentLocalAssignment = (
  model: ReadModel,
  sessionId: SessionId,
  graphId: ConstellationId,
  owns?: (attempt: Attempt) => boolean
) => {
  const record = model.constellations.get(graphId);

  if (!record) return null;
  const attempt = currentGraphAssignment(record.graph, sessionId, record.graph.hostId);

  return attempt && !record.stale.has(attempt.id) && owns?.(attempt) !== false ? attempt : null;
};

/** Attempt bindings only append, so this index is derived once and updated after durable commits. */
export class StartupGraphIndex {
  readonly queuedTurns = new Map<SessionId, TurnId>();
  readonly sessions = new Map<SessionId, Set<ConstellationId>>();
  constructor(model: ReadModel) {
    for (const record of model.constellations.values())
      for (const attempt of record.graph.attempts) this.add(attempt.sessionId, record.graph.id);
  }
  add(sessionId: SessionId, graphId: ConstellationId) {
    const graphs = this.sessions.get(sessionId) ?? new Set<ConstellationId>();
    graphs.add(graphId);
    this.sessions.set(sessionId, graphs);
  }
  committed(event: DomainEvent) {
    if (
      DomainEvent.isAnyOf(["TurnEnded"])(event) &&
      this.queuedTurns.get(event.turn.sessionId) === event.turn.id
    )
      this.queuedTurns.delete(event.turn.sessionId);

    if (DomainEvent.isAnyOf(["AttemptStarted"])(event))
      this.add(event.attempt.sessionId, event.constellationId);
  }
  currentAttempt(model: ReadModel, sessionId: SessionId, pending?: ConstellationId) {
    if (pending !== undefined) {
      const attempt = currentLocalAssignment(model, sessionId, pending);

      if (attempt !== null) return attempt.id;
    }

    for (const id of this.sessions.get(sessionId) ?? []) {
      const attempt = currentLocalAssignment(model, sessionId, id);

      if (attempt !== null) return attempt.id;
    }

    return null;
  }
  graphs(model: ReadModel, sessionId: SessionId): ReadonlyArray<Constellation> {
    return [...(this.sessions.get(sessionId) ?? [])].flatMap(
      (id) => model.constellations.get(id)?.graph ?? []
    );
  }
}
