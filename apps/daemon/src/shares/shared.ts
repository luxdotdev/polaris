/**
 * Whether an Agent Session is shared right now: a live Share targets it, or the Constellation
 * it leads, works for or navigates. A shared session queues Turns sent while one is in flight.
 */
import {
  isShareLive,
  type SessionId,
  type Share,
  shareCovers,
  ShareTarget,
} from "@polaris/protocol";
import type { ReadModel } from "../store/model.ts";

/** The Constellation `sessionId` belongs to, as its Lead, a Worker or its Navigator; or null. */
export const constellationOf = (model: ReadModel, sessionId: SessionId) => {
  const worker = model.sessions.get(sessionId)?.session.worker ?? null;

  if (worker !== null) return worker.constellationId;

  for (const { graph } of model.constellations.values())
    if (graph.leadSessionId === sessionId || graph.navigatorSessionId === sessionId)
      return graph.id;

  return null;
};

/** A Lead whose Constellation has a Navigator attached is shared only through it (ADR 0124). */
export const isNavigatedLead = (model: ReadModel, sessionId: SessionId) =>
  [...model.constellations.values()].some(
    ({ graph }) => graph.leadSessionId === sessionId && graph.navigatorSessionId != null
  );

/** Privacy considers membership in every graph, not just the first match used to route requests. */
export const sharedMemoryTarget = (model: ReadModel, target: ShareTarget, sessionId: SessionId) =>
  ShareTarget.match(target, {
    Session: (direct) => direct.sessionId === sessionId,
    Constellation: ({ constellationId }) => {
      const graph = model.constellations.get(constellationId)?.graph;

      return (
        model.sessions.get(sessionId)?.session.worker?.constellationId === constellationId ||
        graph?.leadSessionId === sessionId ||
        graph?.navigatorSessionId === sessionId ||
        graph?.attempts.some(
          (attempt) =>
            attempt.sessionId === sessionId || attempt.inspection?.sessionId === sessionId
        ) === true
      );
    },
  });

export const isSessionShared = (
  model: ReadModel,
  shares: ReadonlyArray<Share>,
  sessionId: SessionId,
  now: number
): boolean => {
  if (shares.length === 0) return false;
  const touch = { sessionId, constellationId: constellationOf(model, sessionId) };

  return shares.some((share) => isShareLive(share, now) && shareCovers(share.target, touch));
};
