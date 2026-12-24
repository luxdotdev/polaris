/**
 * When the Data Sources list may answer a Data Source Approval for the user (V-387). A pending
 * request proves the Host held no rule when it asked, so a list read before it can't approve it:
 * only one the card sees turn approved, from not approved or its feed's first read, on a live feed.
 * The list may lag a revoke, so it answers only on a Host where the revoke wins anyway (V-380), and
 * only when the Host numbers the approval after the request: a list from before the revoke that led
 * to this request can still arrive late (V-496).
 */
import { ResourceView } from "@polaris/view-state";
import type { DataSource, Sequence } from "@polaris/protocol";
import { Data } from "effect";
import { useState } from "react";
import type { SourcesView } from "../data/hooks.tsx";
import { sourceForTarget } from "./decide.ts";
import type { DataSourceTarget } from "./model.ts";

export type Listing = Data.TaggedEnum<{
  /** Nothing read yet: the feed's first list is read from the Host after it opened. */
  Loading: Record<never, never>;
  /** No live list: failed or the Host away. What it last said proves nothing now. */
  Unknown: Record<never, never>;
  /** `after`: the Host recorded the approval after it raised the request; older Hosts can't say. */
  Approved: { readonly after: boolean };
  NotApproved: Record<never, never>;
}>;

export const Listing = Data.taggedEnum<Listing>();

/** An approval from before the request ended before it, or the Host wouldn't have asked. */
const listingFor = (source: DataSource | undefined, asked: Sequence | undefined): Listing => {
  if (source?.access !== "approved") return Listing.NotApproved();

  if (asked === undefined || source.approvedSequence === undefined)
    return Listing.Approved({ after: false });

  return source.approvedSequence > asked
    ? Listing.Approved({ after: true })
    : Listing.NotApproved();
};

/** What the live list says of the target; a list kept through a failure or the Host away is Unknown. */
export const listingOf = (
  view: SourcesView,
  target: DataSourceTarget,
  asked: Sequence | undefined
): Listing =>
  ResourceView.$match(view, {
    Loading: () => Listing.Loading(),
    Failed: () => Listing.Unknown(),
    Away: () => Listing.Unknown(),
    Empty: () => Listing.NotApproved(),
    Ready: ({ value }) => listingFor(sourceForTarget(value, target), asked),
  });

/** What one card has seen of the live list since it showed its request. */
export interface ListedSeen {
  /** null: the card was shown with a list read before it, or none live. */
  readonly last: "loading" | "approved" | "not-approved" | null;
  /** It saw the target turn approved: an approval recorded after the request was raised. */
  readonly turned: boolean;
  /** Ever since it did, the Host was one where a revoke wins: none it took before is hidden here. */
  readonly trusted: boolean;
}

export const LISTED_START: ListedSeen = { last: null, turned: false, trusted: false };

const read = (seen: ListedSeen, listing: Listing): Pick<ListedSeen, "last" | "turned"> =>
  Listing.$match(listing, {
    Loading: () => (seen.last === null ? { last: "loading" as const, turned: false } : seen),
    Unknown: () => seen,
    NotApproved: () => ({ last: "not-approved" as const, turned: false }),
    Approved: () => ({
      last: "approved" as const,
      turned: seen.turned || seen.last === "not-approved" || seen.last === "loading",
    }),
  });

/** The next reading; the same object when nothing changed. */
export const listedStep = (seen: ListedSeen, listing: Listing, revokeWins: boolean): ListedSeen => {
  const { last, turned } = read(seen, listing);
  const trusted = turned && revokeWins && (seen.trusted || !seen.turned);

  return last === seen.last && turned === seen.turned && trusted === seen.trusted
    ? seen
    : { last, turned, trusted };
};

/** The live list says approved, and the card saw it turn so: approved after the request was raised. */
export const approvedSince = (seen: ListedSeen, listing: Listing) =>
  seen.turned && Listing.$is("Approved")(listing);

/** The card answers for the user only then, on the Host's own order, and only where a revoke wins. */
export const answersForUser = (seen: ListedSeen, listing: Listing) =>
  seen.trusted && approvedSince(seen, listing) && Listing.$is("Approved")(listing) && listing.after;

export interface ListedApproval {
  /** The target was approved while the card showed its request. */
  readonly alreadyApproved: boolean;
  /** The card may answer the request for the user now. */
  readonly forUser: boolean;
}

/** For one card: what the Data Sources list says of its target, and whether it may answer on it. */
export const useListedApproval = (
  sources: SourcesView,
  target: DataSourceTarget,
  asked: Sequence | undefined,
  revokeWins: boolean
): ListedApproval => {
  const listing = listingOf(sources, target, asked);
  const [seen, setSeen] = useState(LISTED_START);
  const next = listedStep(seen, listing, revokeWins);

  // Derived from what this card was shown, so it is set while rendering (React's derived state).
  if (next !== seen) setSeen(next);

  return {
    alreadyApproved: approvedSince(next, listing),
    forUser: answersForUser(next, listing),
  };
};
