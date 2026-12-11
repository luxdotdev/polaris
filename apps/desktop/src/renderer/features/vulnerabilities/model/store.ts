/**
 * Each Workspace's view, kept while the user moves around: the sidebar's tab, the facets, and
 * the Vulnerability and Sweep open in the detail.
 */
import type { SweepId, VulnerabilityCheckout, VulnerabilityId } from "@polaris/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { ALL_CHECKOUTS, type BookListing } from "./books.ts";
import type { ListingStore } from "./listing.ts";
import { DEFAULT_FACETS, type Facets } from "./facets.ts";
import { atKey, type VulnerabilitiesAt } from "./feed.ts";
import type { LinkProblem } from "./intent.ts";
import { resetChanges } from "./changes.ts";

export type SidebarTab = "vulnerabilities" | "sweeps";

export interface SweepFacets {
  readonly state: "running" | "done" | null;
  /** A `runnerLabel`. */
  readonly runner: string | null;
  readonly text: string;
}

export interface VulnerabilitiesView {
  /** Which books the view reads (ADR 0146); all checkouts until the user picks one. */
  readonly checkout: VulnerabilityCheckout;
  readonly tab: SidebarTab;
  readonly facets: Facets;
  readonly sweepFacets: SweepFacets;
  /** Null shows the first in the list. */
  readonly open: VulnerabilityId | null;
  readonly openSweep: SweepId | null;
  /** A record a link asked for, shown once the feed has it (`revealFacets`). */
  readonly focus: VulnerabilityId | null;
  /** A record a link asked for that this Workspace doesn't have. */
  readonly missing: VulnerabilityId | null;
}

export const EMPTY_VIEW: VulnerabilitiesView = {
  checkout: ALL_CHECKOUTS,
  tab: "vulnerabilities",
  facets: DEFAULT_FACETS,
  sweepFacets: { state: null, runner: null, text: "" },
  open: null,
  openSweep: null,
  focus: null,
  missing: null,
};

const store = createStore<Readonly<Record<string, VulnerabilitiesView>>>(() => ({}));

export const readView = (at: VulnerabilitiesAt) => store.getState()[atKey(at)] ?? EMPTY_VIEW;

export const updateView = (at: VulnerabilitiesAt, change: Partial<VulnerabilitiesView>) =>
  store.setState((s) => ({ ...s, [atKey(at)]: { ...readView(at), ...change } }));

export const useVulnerabilitiesView = (at: VulnerabilitiesAt) =>
  useStore(store, (s) => s[atKey(at)] ?? EMPTY_VIEW);

/** Opens `id` from a link: its tab, the record, and once it arrives, facets that show it. */
export const focusVulnerability = (at: VulnerabilitiesAt, id: VulnerabilityId) =>
  updateView(at, {
    tab: "vulnerabilities",
    checkout: ALL_CHECKOUTS,
    open: id,
    focus: id,
    missing: null,
  });

/** Why the last link couldn't open its Workspace; cleared when the user moves on. */
export const linkProblemStore = createStore<{ readonly problem: LinkProblem | null }>(() => ({
  problem: null,
}));

export const useLinkProblem = () => useStore(linkProblemStore, (s) => s.problem);

/** Each Workspace's last book listing (ADR 0146), kept across selections so the picker stays. */
const listings = createStore<Readonly<Record<string, BookListing>>>(() => ({}));

/** The held listings, for the pager that keeps them (model/listing.ts). */
export const listingStore: ListingStore = {
  get: (at) => listings.getState()[atKey(at)] ?? null,
  set: (at, listing) => listings.setState((s) => ({ ...s, [atKey(at)]: listing })),
};

export const useListing = (at: VulnerabilitiesAt): BookListing | null =>
  useStore(listings, (s) => s[atKey(at)] ?? null);

/** Tests and previews start each scene from nothing. */
export const resetViews = () => {
  store.setState({}, true);
  listings.setState({}, true);
  linkProblemStore.setState({ problem: null });
  resetChanges();
};
