/**
 * /stats data (ENG-1390): Axiom when the stats query token is set; seeded fixtures in development
 * and tests; nothing in production without credentials.
 */
import { bundledPrices } from "@polaris/client/usage";
import type { AxiomQueryConfig } from "@polaris/telemetry";
import { generateTelemetryFixtures } from "@polaris/telemetry/fixtures";
import { axiomRecordSource } from "./axiom";
import { PUBLIC_STATS } from "./floor";
import { statsGateOpen } from "./gate";
import { reportRecordSource, type StatsRecordSource } from "./records";
import { buildSnapshot } from "./snapshot";
import type { StatsOptions, StatsOrigin, StatsSnapshot } from "./types";

export * from "./types";

export { PUBLIC_FLOOR, PUBLIC_STATS } from "./floor";

export { statsGateOpen } from "./gate";

/** Enough fixture Hosts that most Models clear the floor and the rarest fold into Other. */
const FIXTURE_HOSTS = 400;

/** A seeded backfill beside the live fixtures, so the internal origin filter has two sides. */
const FIXTURE_SEED_HOSTS = 30;

/** Fixtures generated on first use, since generating them takes seconds. */
const fixtureSource = (origin: StatsOrigin): StatsRecordSource => {
  let source: StatsRecordSource | null = null;

  const get = () =>
    (source ??= reportRecordSource(
      [
        ...generateTelemetryFixtures({ days: 180, hosts: FIXTURE_HOSTS }),
        ...generateTelemetryFixtures({
          seed: 7,
          days: 90,
          hosts: FIXTURE_SEED_HOSTS,
          origin: "seed",
        }),
      ],
      origin
    ));

  return { latestDay: () => get().latestDay(), records: (window) => get().records(window) };
};

/** The environment the data source is chosen from. */
export interface StatsEnv {
  readonly POLARIS_STATS_AXIOM_TOKEN?: string;
  readonly POLARIS_STATS_AXIOM_DATASET?: string;
  readonly AXIOM_DOMAIN?: string;
  readonly NODE_ENV?: string;
}

export interface StatsData {
  readonly source: StatsRecordSource;
  /** Synthetic fixtures, labelled as such wherever they show. */
  readonly sample: boolean;
}

/** Where figures come from: Axiom when configured, fixtures outside production, else nowhere. */
export const statsData = (origin: StatsOrigin, env: StatsEnv = process.env): StatsData | null => {
  const token = env.POLARIS_STATS_AXIOM_TOKEN;
  const dataset = env.POLARIS_STATS_AXIOM_DATASET;

  if (token && dataset) {
    const config: AxiomQueryConfig = { token, dataset, fetch: (url, init) => fetch(url, init) };
    const domain = env.AXIOM_DOMAIN;

    return {
      source: axiomRecordSource(domain ? { ...config, domain } : config, origin),
      sample: false,
    };
  }

  if (env.NODE_ENV === "production") return null;

  return { source: fixtureSource(origin), sample: true };
};

/** A snapshot under any options (the public page, or an internal view with the floor off). */
export const statsSnapshotFor = async (
  options: StatsOptions,
  env: StatsEnv = process.env
): Promise<StatsSnapshot | null> => {
  const data = statsData(options.origin, env);

  if (data === null) return null;
  const snapshot = await buildSnapshot(data.source, bundledPrices(), options);

  return { ...snapshot, sample: data.sample };
};

/** What the public page may show: figures only once the gate is open. */
export type PublicStats =
  | { readonly available: true; readonly snapshot: StatsSnapshot }
  | { readonly available: false };

export const publicStatsFrom = (snapshot: StatsSnapshot | null): PublicStats =>
  snapshot !== null && statsGateOpen(snapshot)
    ? { available: true, snapshot }
    : { available: false };

let cached: {
  readonly day: string;
  readonly snapshot: Promise<StatsSnapshot | null>;
} | null = null;

/** The public options' snapshot before the gate, for the gate itself and the internal preview. */
export const publicSnapshot = (): Promise<StatsSnapshot | null> => {
  const day = new Date().toISOString().slice(0, 10);

  if (cached?.day !== day) {
    const snapshot = statsSnapshotFor(PUBLIC_STATS);

    cached = { day, snapshot };
    // A failed build isn't kept, so the next request tries again.
    snapshot.catch(() => {
      if (cached?.snapshot === snapshot) cached = null;
    });
  }

  return cached.snapshot;
};

/** What every /stats page, download and the nav share; rebuilt once the UTC day changes. */
export const publicStats = (): Promise<PublicStats> => publicSnapshot().then(publicStatsFrom);
