/**
 * What a Teammate's session feed leaves out: the owner's Secret Requests and their answers,
 * and the owner's Asides (ADR 0125).
 */
import { type ApprovalRequest, AsideEvent, SessionStreamItem } from "@polaris/protocol";
import { Predicate, Schema, Stream } from "effect";

const isAsideEvent = Schema.is(AsideEvent);

const shown = (request: ApprovalRequest) => request.kind !== "secret";

/** Whether a Teammate sees `item`: never a Secret Request, a secret provided for one, or an Aside. */
const seen = (item: SessionStreamItem): boolean => {
  if (!Predicate.isTagged(item, "Event")) return !Predicate.isTagged(item, "AsideDelta");
  const { event } = item.envelope;

  if (isAsideEvent(event)) return false;

  if (Predicate.isTagged(event, "ApprovalRequested")) return shown(event.request);

  return !(
    Predicate.isTagged(event, "ApprovalResolved") && Predicate.isTagged(event.decision, "Provided")
  );
};

const withoutSecrets = (item: SessionStreamItem): SessionStreamItem => {
  if (!Predicate.isTagged(item, "Snapshot")) return item;
  const { asides, ...snapshot } = item;

  return asides === undefined && item.pendingApprovals.every(shown)
    ? item
    : SessionStreamItem.cases.Snapshot.make({
        ...snapshot,
        pendingApprovals: item.pendingApprovals.filter(shown),
      });
};

/** A session feed as a Teammate reads it. */
export const teammateSessionFeed = <E, R>(items: Stream.Stream<SessionStreamItem, E, R>) =>
  items.pipe(Stream.filter(seen), Stream.map(withoutSecrets));
