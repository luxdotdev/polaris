/** What /stats publishes: plain JSON, every group already past the privacy floor (ENG-1390). */

export const RANGES = [7, 30, 90] as const;

/** Which Reports count: released installs, `origin: seed` backfill, or both (internal views only). */
export const ORIGINS = ["live", "seed", "both"] as const;

export type StatsOrigin = (typeof ORIGINS)[number];

/** How a snapshot is built: the public page uses the 25-Host floor and live Reports only. */
export interface StatsOptions {
  /** Hosts a group needs before it is named; 0 names every group. */
  readonly floor: number;
  readonly origin: StatsOrigin;
}

export type Range = (typeof RANGES)[number];

/** Which Agent Sessions a Model share counts. */
export const SCOPES = ["all", "interactive", "constellations"] as const;

export type Scope = (typeof SCOPES)[number];

/** One group's totals on one day: a Model key, a lab, or Other. */
export interface ShareRow {
  readonly day: string;
  readonly group: string;
  readonly outputTokens: number;
  readonly turns: number;
  /** Estimated at API list prices, USD; tokens of unpriced Models count as 0. */
  readonly spendUsd: number;
}

/** The first day a Model clears the floor inside the range, when it wasn't there on the range's first day. */
export interface Arrival {
  readonly day: string;
  readonly group: string;
}

/** A group's average daily share of active Hosts. */
export interface HostShare {
  readonly group: string;
  readonly share: number;
}

export interface Headline {
  readonly outputTokens: number;
  readonly turns: number;
  /** Hosts whose Daemon sent at least one Report. */
  readonly activeHosts: number;
  readonly medianTokensPerSec: number | null;
  readonly medianTtftMs: number | null;
  /** Share of Turns started by Constellation workers and Loop sweeps. */
  readonly constellationTurnShare: number;
  readonly previous: {
    readonly outputTokens: number;
    readonly turns: number;
    readonly activeHosts: number;
    readonly medianTokensPerSec: number | null;
  };
}

export interface ModelSpeed {
  readonly group: string;
  /** The Harness that ran most of this Model's output tokens. */
  readonly harness: string;
  readonly tokensPerSec: number | null;
  readonly ttftMs: number | null;
  readonly turns: number;
  readonly outputTokens: number;
  /** Null when no price list has the Model. */
  readonly spendUsd: number | null;
}

export interface MixBucket {
  readonly bucket: string;
  readonly share: number;
}

export interface Mix {
  /** Hosts by the Harness behind most of their output tokens. */
  readonly harness: ReadonlyArray<MixBucket>;
  readonly os: ReadonlyArray<MixBucket>;
  readonly performanceClass: ReadonlyArray<MixBucket>;
}

export interface HarnessRank {
  readonly harness: string;
  /** The Harness's most-used Model past the floor within it; null when none is. */
  readonly topModel: string | null;
  readonly outputTokens: number;
  readonly turns: number;
  /** Average daily share of active Hosts that ran the Harness. */
  readonly reach: number;
}

export interface RangeStats {
  readonly range: Range;
  readonly first: string;
  readonly last: string;
  readonly headline: Headline;
  readonly modelShare: Readonly<Record<Scope, ReadonlyArray<ShareRow>>>;
  readonly arrivals: Readonly<Record<Scope, ReadonlyArray<Arrival>>>;
  readonly reach: ReadonlyArray<HostShare>;
  readonly preference: ReadonlyArray<HostShare>;
  readonly speed: ReadonlyArray<ModelSpeed>;
  readonly mix: Mix;
  readonly labShare: ReadonlyArray<ShareRow>;
  readonly harnesses: ReadonlyArray<HarnessRank>;
}

export interface ModelInfo {
  readonly name: string;
  readonly lab: string;
}

export interface StatsSnapshot {
  /** True when the figures are synthetic fixtures, not Reports (no Axiom credentials). */
  readonly sample: boolean;
  readonly generatedAt: string;
  /** The last day counted. */
  readonly through: string;
  readonly floor: number;
  readonly origin: StatsOrigin;
  /** Eligible Hosts that sent any Report on the last day counted; the public gate reads it. */
  readonly latestDayHosts: number;
  /** When the API list prices behind every spend estimate were fetched. */
  readonly pricesFetchedAt: string;
  readonly models: Readonly<Record<string, ModelInfo>>;
  readonly ranges: Readonly<Record<`${Range}`, RangeStats>>;
}
