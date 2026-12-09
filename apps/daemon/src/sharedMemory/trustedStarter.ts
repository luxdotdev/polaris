import { Starter, type SessionId } from "@polaris/protocol";
import type { ReadModel } from "../store/model.ts";
import { sessionLineage } from "../store/sessionLineage.ts";

export const hasTrustedStarter = (model: ReadModel, sessionId: SessionId) => {
  for (const id of sessionLineage(model, [sessionId])) {
    const session = model.sessions.get(id)?.session;

    if (session === undefined || session.worker?.role === "inspector") return false;

    if (session.worker != null && !model.constellations.has(session.worker.constellationId))
      return false;

    if (Starter.isAnyOf(["RemoteAgent", "Extension"])(session.starter)) return false;
  }

  return true;
};
