/**
 * The sidebar's facets (Paper V1): status, evidence, Severity and Sweep, plus the filter well.
 * Each facet's counts apply every other facet, so a count says what picking it would show.
 */
import {
  rankVulnerabilities,
  type Severity,
  type SweepId,
  type Vulnerability,
  type VulnerabilityStatus,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { locationLabel } from "./copy.ts";

export type Evidence = "Proved" | "Reasoned";

export interface Facets {
  /** Null shows every status. */
  readonly status: VulnerabilityStatus | null;
  readonly evidence: Evidence | null;
  readonly severity: Severity | null;
  readonly sweep: SweepId | null;
  readonly text: string;
}

export const DEFAULT_FACETS: Facets = {
  status: "open",
  evidence: null,
  severity: null,
  sweep: null,
  text: "",
};

type Facet = Exclude<keyof Facets, "text">;

const codePaths = (v: Vulnerability) => v.locations.map(locationLabel);

const textMatches = (v: Vulnerability, text: string) => {
  const needle = text.trim().toLowerCase();

  if (needle === "") return true;

  return [v.title, v.id, ...codePaths(v)].some((s) => s.toLowerCase().includes(needle));
};

/** Whether a record passes each facet's value; null passes everything. */
type FacetTests = { readonly [F in Facet]: (v: Vulnerability, value: Facets[F]) => boolean };

const TESTS: FacetTests = {
  status: (v, value) => value === null || v.status === value,
  evidence: (v, value) => value === null || Predicate.isTagged(v.evidence, value),
  severity: (v, value) => value === null || v.severity === value,
  sweep: (v, value) => value === null || v.credits.some((c) => c.sweepId === value),
};

const matches = (v: Vulnerability, facets: Facets, except: Facet | null = null) =>
  textMatches(v, facets.text) &&
  (except === "status" || TESTS.status(v, facets.status)) &&
  (except === "evidence" || TESTS.evidence(v, facets.evidence)) &&
  (except === "severity" || TESTS.severity(v, facets.severity)) &&
  (except === "sweep" || TESTS.sweep(v, facets.sweep));

/** What the list shows: Severity, then Proved before Reasoned, then the order recorded. */
export const shown = (
  vulnerabilities: ReadonlyArray<Vulnerability>,
  facets: Facets
): ReadonlyArray<Vulnerability> =>
  rankVulnerabilities(vulnerabilities.filter((v) => matches(v, facets)));

/** How many each value of `facet` would show, with the other facets applied. */
export const facetCount = <F extends Facet>(
  vulnerabilities: ReadonlyArray<Vulnerability>,
  facets: Facets,
  facet: F,
  value: NonNullable<Facets[F]>
): number =>
  vulnerabilities.filter((v) => matches(v, facets, facet) && TESTS[facet](v, value)).length;

/** Picking the selected value again clears it; status falls back to all. */
export const toggleFacet = <F extends Facet>(
  facets: Facets,
  facet: F,
  value: NonNullable<Facets[F]>
): Facets => ({ ...facets, [facet]: facets[facet] === value ? null : value });

/** "3 fixed and 1 dismissed are hidden by the status filter.": null when none is hidden. */
export const hiddenByStatus = (
  vulnerabilities: ReadonlyArray<Vulnerability>,
  facets: Facets
): string | null => {
  if (facets.status === null) return null;
  const others = (["open", "fixed", "dismissed"] as const).filter((s) => s !== facets.status);

  const parts = others.flatMap((status) => {
    const n = facetCount(vulnerabilities, facets, "status", status);

    return n === 0 ? [] : [`${n} ${status}`];
  });

  if (parts.length === 0) return null;
  const total = others.reduce((n, s) => n + facetCount(vulnerabilities, facets, "status", s), 0);

  return `${parts.join(" and ")} ${total === 1 ? "is" : "are"} hidden by the status filter.`;
};

/** Facets that show `v`: these when they already do, else the defaults on its status. */
export const revealFacets = (v: Vulnerability, facets: Facets): Facets =>
  matches(v, facets) ? facets : { ...DEFAULT_FACETS, status: v.status };
