import type { ConstellationId, SessionId } from "@polaris/protocol";
import type { ConstellationRecord } from "../../store/constellation.ts";

/**
 * The Leads running under a Navigator: each is its Constellation's cost, so it takes no slot of
 * the Navigator's start budget (ADR 0122).
 */
export const navigatedLeads = (
  constellations: ReadonlyMap<ConstellationId, ConstellationRecord>
): ReadonlySet<SessionId> =>
  new Set(
    [...constellations.values()].flatMap(({ graph }) =>
      graph.navigatorSessionId == null ? [] : [graph.leadSessionId]
    )
  );
