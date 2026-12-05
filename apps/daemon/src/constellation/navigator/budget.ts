import type { AgentSession, ConstellationId, SessionId } from "@polaris/protocol";
import { Predicate } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";

/**
 * The Leads running under the Navigator that started them: each is its Constellation's cost, so
 * it takes no slot of the Navigator's start budget (ADR 0122).
 */
export const navigatedLeads = (
  constellations: ReadonlyMap<ConstellationId, ConstellationRecord>,
  sessions: ReadonlyMap<SessionId, { readonly session: AgentSession }>
): ReadonlySet<SessionId> =>
  new Set(
    [...constellations.values()].flatMap(({ graph }) => {
      const starter = sessions.get(graph.leadSessionId)?.session.starter;

      return graph.navigatorSessionId != null &&
        Predicate.isTagged(starter, "AgentSession") &&
        starter.sessionId === graph.navigatorSessionId
        ? [graph.leadSessionId]
        : [];
    })
  );
