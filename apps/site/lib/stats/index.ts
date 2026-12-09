/**
 * /stats data (ENG-1390): Axiom when the stats query token is set, otherwise seeded fixtures, so
 * dev, previews and tests render without credentials.
 */
import { bundledPrices } from "@polaris/client/usage";
import type { AxiomQueryConfig } from "@polaris/telemetry";
import { generateTelemetryFixtures } from "@polaris/telemetry/fixtures";
import { axiomRecordSource } from "./axiom";
import { reportRecordSource, type StatsRecordSource } from "./records";
import { buildSnapshot } from "./snapshot";
import type { StatsSnapshot } from "./types";

export * from "./types";

/** Enough fixture Hosts that most Models clear the floor and the rarest fold into Other. */
const FIXTURE_HOSTS = 400;

const axiomSource = (): StatsRecordSource | null => {
  const token = process.env.POLARIS_STATS_AXIOM_TOKEN;
  const dataset = process.env.POLARIS_STATS_AXIOM_DATASET;

  if (!token || !dataset) return null;
  const config: AxiomQueryConfig = { token, dataset, fetch: (url, init) => fetch(url, init) };
  const domain = process.env.AXIOM_DOMAIN;

  return axiomRecordSource(domain ? { ...config, domain } : config);
};

const build = async (): Promise<StatsSnapshot> => {
  const axiom = axiomSource();

  const source =
    axiom ?? reportRecordSource(generateTelemetryFixtures({ days: 180, hosts: FIXTURE_HOSTS }));

  const snapshot = await buildSnapshot(source, bundledPrices());

  return { ...snapshot, sample: axiom === null };
};

let cached: { readonly day: string; readonly snapshot: Promise<StatsSnapshot> } | null = null;

/** The snapshot every /stats page and download shares; rebuilt once the UTC day changes. */
export const statsSnapshot = (): Promise<StatsSnapshot> => {
  const day = new Date().toISOString().slice(0, 10);

  if (cached?.day !== day) {
    const snapshot = build();

    cached = { day, snapshot };
    // A failed build isn't kept, so the next request tries again.
    snapshot.catch(() => {
      if (cached?.snapshot === snapshot) cached = null;
    });
  }

  return cached.snapshot;
};
