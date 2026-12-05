import { ConstellationEvent } from "@polaris/protocol";
import { Predicate } from "effect";
import type { ConstellationDecision } from "../../engine/constellation.ts";
import { type ConstellationRecord, graphEvent } from "../../store/constellation.ts";
import { accepted } from "../projections.ts";

type Reason = Extract<ConstellationEvent, { _tag: "NavigatorReleased" }>["reason"];

/** Completing with a live Task left unaccepted is a cancel; every Task accepted is completed. */
const completedReason = (record: ConstellationRecord): Reason =>
  record.graph.tasks.every((task) => task.canceled || accepted(record.graph, task.id))
    ? "completed"
    : "canceled";

/**
 * Frees the Navigator in the commit that completes, cancels or archives its Constellation: the
 * decision gains `NavigatorReleased` after its last graph event.
 */
export const withNavigatorRelease = (
  record: ConstellationRecord | undefined,
  decision: ConstellationDecision
): ConstellationDecision => {
  const sessionId = record?.graph.navigatorSessionId ?? null;

  if (record === undefined || sessionId === null || decision.rejection !== null) return decision;

  const graphEvents = decision.events.flatMap((event) => graphEvent(event) ?? []);

  const closed = graphEvents.findLast(
    (event) =>
      Predicate.isTagged(event, "ConstellationStateChanged") &&
      (event.state === "completed" || event.state === "archived")
  );

  if (closed === undefined || !Predicate.isTagged(closed, "ConstellationStateChanged"))
    return decision;

  return {
    rejection: null,
    events: [
      ...decision.events,
      ConstellationEvent.cases.NavigatorReleased.make({
        constellationId: record.graph.id,
        revision: Math.max(...graphEvents.map((event) => event.revision)) + 1,
        sessionId,
        reason: closed.state === "archived" ? "archived" : completedReason(record),
      }),
    ],
  };
};
