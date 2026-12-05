/**
 * Whether an Agent Session is shared right now: a live Share targets it, or the Constellation
 * it leads, works for or navigates. A shared session queues Turns sent while one is in flight.
 */
import { isShareLive, type SessionId, type Share, shareCovers } from "@polaris/protocol";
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
