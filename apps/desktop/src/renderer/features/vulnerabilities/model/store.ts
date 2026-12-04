/**
 * Each Workspace's view, kept while the user moves around: the sidebar's tab, the facets, and
 * the Vulnerability and Sweep open in the detail.
 */
import type { SweepId, VulnerabilityId } from "@polaris/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { DEFAULT_FACETS, type Facets } from "./facets.ts";
import { atKey, type VulnerabilitiesAt } from "./feed.ts";

export type SidebarTab = "vulnerabilities" | "sweeps";

export interface SweepFacets {
  readonly state: "running" | "done" | null;
  /** A `runnerLabel`. */
  readonly runner: string | null;
  readonly text: string;
}

export interface VulnerabilitiesView {
  readonly tab: SidebarTab;
  readonly facets: Facets;
  readonly sweepFacets: SweepFacets;
  /** Null shows the first in the list. */
  readonly open: VulnerabilityId | null;
  readonly openSweep: SweepId | null;
  /** A record a link asked for, shown once the feed has it (`revealFacets`). */
  readonly focus: VulnerabilityId | null;
}

export const EMPTY_VIEW: VulnerabilitiesView = {
  tab: "vulnerabilities",
  facets: DEFAULT_FACETS,
  sweepFacets: { state: null, runner: null, text: "" },
  open: null,
  openSweep: null,
  focus: null,
};

const store = createStore<Readonly<Record<string, VulnerabilitiesView>>>(() => ({}));

export const readView = (at: VulnerabilitiesAt) => store.getState()[atKey(at)] ?? EMPTY_VIEW;

export const updateView = (at: VulnerabilitiesAt, change: Partial<VulnerabilitiesView>) =>
  store.setState((s) => ({ ...s, [atKey(at)]: { ...readView(at), ...change } }));

export const useVulnerabilitiesView = (at: VulnerabilitiesAt) =>
  useStore(store, (s) => s[atKey(at)] ?? EMPTY_VIEW);

/** Opens `id` from a link: its tab, the record, and once it arrives, facets that show it. */
export const focusVulnerability = (at: VulnerabilitiesAt, id: VulnerabilityId) =>
  updateView(at, { tab: "vulnerabilities", open: id, focus: id });

/** Tests and previews start each scene from nothing. */
export const resetViews = () => store.setState({}, true);
