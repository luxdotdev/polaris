/**
 * When the Data Sources list may answer a Data Source Approval for the user (V-387). A pending
 * request proves the Host held no rule when it asked, so a list read before it can't approve it:
 * only one the card sees turn approved, from not approved or its feed's first read, on a live feed.
 */
import { ResourceView } from "@polaris/view-state";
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
  Approved: Record<never, never>;
  NotApproved: Record<never, never>;
}>;

export const Listing = Data.taggedEnum<Listing>();

/** What the live list says of the target; a list kept through a failure or the Host away is Unknown. */
export const listingOf = (view: SourcesView, target: DataSourceTarget): Listing =>
  ResourceView.$match(view, {
    Loading: () => Listing.Loading(),
    Failed: () => Listing.Unknown(),
    Away: () => Listing.Unknown(),
    Empty: () => Listing.NotApproved(),
    Ready: ({ value }) =>
      sourceForTarget(value, target)?.access === "approved"
        ? Listing.Approved()
        : Listing.NotApproved(),
  });

/** What one card has seen of the live list since it showed its request. */
export interface ListedSeen {
  /** null: the card was shown with a list read before it, or none live. */
  readonly last: "loading" | "approved" | "not-approved" | null;
  /** It saw the target turn approved: an approval recorded after the request was raised. */
  readonly turned: boolean;
}

export const LISTED_START: ListedSeen = { last: null, turned: false };

/** The next reading; the same object when nothing changed. */
export const listedStep = (seen: ListedSeen, listing: Listing): ListedSeen =>
  Listing.$match(listing, {
    Loading: () => (seen.last === null ? { last: "loading" as const, turned: false } : seen),
    Unknown: () => seen,
    NotApproved: () =>
      seen.last === "not-approved" && !seen.turned
        ? seen
        : { last: "not-approved" as const, turned: false },
    Approved: () => {
      const turned = seen.turned || seen.last === "not-approved" || seen.last === "loading";

      return seen.last === "approved" && seen.turned === turned
        ? seen
        : { last: "approved" as const, turned };
    },
  });

/** The card answers for the user only while the live list says approved and it saw it turn so. */
export const answersForUser = (seen: ListedSeen, listing: Listing) =>
  seen.turned && Listing.$is("Approved")(listing);

/** For one card: whether the Data Sources list lets it answer its request for the user now. */
export const useListedApproval = (sources: SourcesView, target: DataSourceTarget): boolean => {
  const listing = listingOf(sources, target);
  const [seen, setSeen] = useState(LISTED_START);
  const next = listedStep(seen, listing);

  // Derived from what this card was shown, so it is set while rendering (React's derived state).
  if (next !== seen) setSeen(next);

  return answersForUser(next, listing);
};
