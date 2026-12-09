import {
  changesConstellationListing,
  constellationListings,
  constellationSummaryOf,
  foldConstellationListings,
  navigatedLeads,
  type EventEnvelope,
  type SessionId,
  SessionStreamItem,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { LiveItem } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";

/** Graph events are read internally in log order; a Share only sees a boolean for its session. */
export const sharedAttentionSource =
  (sessionId: SessionId, sessionFilter: ((item: LiveItem) => boolean) | undefined) =>
  (item: LiveItem) =>
    (item.sessionId === sessionId && (sessionFilter?.(item) ?? true)) ||
    (Predicate.isTagged(item, "Event") && changesConstellationListing(item.envelope.event));

export const sharedAttention = (model: ReadModel, sessionId: SessionId) => {
  let listings = constellationListings(
    [...model.constellations.values()].map(({ graph }) => constellationSummaryOf(graph))
  );

  let quietLead = navigatedLeads(listings).has(sessionId);

  const advance = (envelope: EventEnvelope) => {
    const next = foldConstellationListings(listings, envelope.event);

    if (next === listings) return null;
    listings = next;
    const quiet = navigatedLeads(listings).has(sessionId);

    if (quiet === quietLead) return null;
    quietLead = quiet;

    return SessionStreamItem.cases.SessionAttention.make({
      sequence: envelope.sequence,
      sessionId,
      quietLead,
    });
  };

  return { quietLead, advance };
};
