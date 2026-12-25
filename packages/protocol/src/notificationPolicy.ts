import { Match } from "effect";
import { type ConstellationSummary, constellationSummaryOf } from "./constellation/domain.ts";
import { DomainEvent } from "./events.ts";
import type { AgentSession, ApprovalRequest } from "./domain.ts";
import { finalWatchTriggered, type TurnTrigger, watchTriggered } from "./turnTrigger.ts";

type Listing = { readonly [K in keyof ConstellationSummary]: ConstellationSummary[K] };

export type ConstellationListings = ReadonlyMap<string, Listing>;

export const constellationListings = (
  summaries: ReadonlyArray<Listing> = []
): ConstellationListings => new Map(summaries.map((summary) => [summary.id, summary]));

export const changesConstellationListing = DomainEvent.isAnyOf([
  "ConstellationStarted",
  "ConstellationStateChanged",
  "LeadChanged",
  "NavigatorAttached",
  "NavigatorReleased",
  "WorkspaceRemoved",
]);

/** The Host feed carries the same attachment, release and handover facts as the graph feed. */
export const foldConstellationListings = (
  listings: ConstellationListings,
  event: DomainEvent
): ConstellationListings => {
  if (!changesConstellationListing(event)) return listings;
  const put = (id: string, listing: Listing) => new Map(listings).set(id, listing);

  const patch = (id: string, fields: Partial<Listing>) => {
    const listing = listings.get(id);

    return listing === undefined ? listings : put(id, { ...listing, ...fields });
  };

  return Match.value(event).pipe(
    Match.tags({
      ConstellationStarted: ({ constellation }) =>
        put(constellation.id, constellationSummaryOf(constellation)),
      ConstellationStateChanged: ({ constellationId, state }) => patch(constellationId, { state }),
      LeadChanged: ({ constellationId, to }) => patch(constellationId, { leadSessionId: to }),
      NavigatorAttached: ({ constellationId, sessionId }) =>
        patch(constellationId, { navigatorSessionId: sessionId }),
      NavigatorReleased: ({ constellationId, sessionId }) =>
        listings.get(constellationId)?.navigatorSessionId === sessionId
          ? patch(constellationId, { navigatorSessionId: null })
          : listings,
      WorkspaceRemoved: ({ workspaceId }) =>
        new Map([...listings].filter(([, listing]) => listing.workspaceId !== workspaceId)),
    }),
    Match.exhaustive
  );
};

type Attachment = Pick<Listing, "leadSessionId" | "navigatorSessionId" | "state">;

/** ADR 0124: only the current Lead of an enabled, open Constellation with a Navigator is quiet. */
export const navigatedLead = (graph: Attachment, enabled: boolean): string | null =>
  enabled &&
  graph.navigatorSessionId != null &&
  graph.state !== "completed" &&
  graph.state !== "archived"
    ? graph.leadSessionId
    : null;

export const navigatedLeads = (listings: ConstellationListings): ReadonlySet<string> => {
  const leads = new Set<string>();

  for (const graph of listings.values()) {
    const lead = navigatedLead(graph, graph.navigatorEnabled ?? false);

    if (lead !== null) leads.add(lead);
  }

  return leads;
};

export const isAttachedNavigator = (
  listings: ConstellationListings,
  sessionId: string
): boolean => {
  for (const graph of listings.values())
    if (
      graph.navigatorSessionId === sessionId &&
      graph.state !== "completed" &&
      graph.state !== "archived"
    )
      return true;

  return false;
};

/** A quiet Lead's question is its Navigator's, until Polaris hands it to the user (`forUser`). */
export const requestNotifies = (
  quietLead: boolean,
  request: Pick<ApprovalRequest, "kind" | "forUser">
) => !quietLead || request.kind !== "question" || request.forUser === true;

/** A Watch speaks through message_user, or through explicit notify on its standalone final Turn. */
export const turnNotifies = (quietLead: boolean, watch: boolean) => !quietLead && !watch;

export const agentNotifies = (quietLead: boolean, trigger: TurnTrigger | null | undefined) =>
  !quietLead && (!watchTriggered(trigger) || finalWatchTriggered(trigger));

export interface SessionAttention {
  readonly session: Pick<AgentSession, "state">;
  readonly pendingApprovals: ReadonlyArray<ApprovalRequest>;
  readonly quietLead?: boolean;
}

export const attentionRequests = (entry: SessionAttention): ReadonlyArray<ApprovalRequest> =>
  entry.quietLead === true
    ? entry.pendingApprovals.filter(
        (request) => request.subagent !== undefined || requestNotifies(true, request)
      )
    : entry.pendingApprovals;

/** A Needs You without a request waits on Continue, not on a question. */
export const sessionNeedsYou = (entry: SessionAttention) =>
  (entry.session.state === "needs-you" && entry.pendingApprovals.length === 0) ||
  attentionRequests(entry).length > 0;
