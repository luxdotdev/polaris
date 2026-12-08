import { Starter, type SessionId } from "@polaris/protocol";
import type { ReadModel } from "../store/model.ts";

export const hasTrustedStarter = (model: ReadModel, sessionId: SessionId) => {
  const pending = [sessionId];
  const seen = new Set<SessionId>();

  while (pending.length > 0) {
    const current = pending.pop()!;

    if (seen.has(current)) continue;
    seen.add(current);
    const session = model.sessions.get(current)?.session;

    if (session === undefined || session.worker?.role === "inspector") return false;

    if (session.worker != null && !model.constellations.has(session.worker.constellationId))
      return false;

    const starter = session.starter;

    if (Starter.isAnyOf(["RemoteAgent", "Extension"])(starter)) return false;

    if (Starter.isAnyOf(["AgentSession"])(starter)) pending.push(starter.sessionId);

    if (session.parentSessionId !== null) pending.push(session.parentSessionId);
  }

  return true;
};
