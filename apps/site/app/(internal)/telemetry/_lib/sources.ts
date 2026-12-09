/**
 * Where the dashboards read from: Axiom when its query token and dataset are set, otherwise the
 * seeded fixtures (development and tests only, or `TELEMETRY_FIXTURES=1`).
 */
import { generateTelemetryFixtures, type TelemetryReport } from "@polaris/telemetry";
import {
  type AxiomQueryConfig,
  createAxiomInternalQuerySource,
  createAxiomQuerySource,
  createFixtureInternalQuerySource,
  createFixtureQuerySource,
  type InternalTelemetryQuerySource,
  type TelemetryFetcher,
  type TelemetryQuerySource,
} from "@polaris/telemetry/query";
import type { AdminEnv } from "../../../../lib/telemetry/adminSession";

export interface Sources {
  readonly kind: "axiom" | "fixtures";
  readonly query: TelemetryQuerySource;
  readonly internal: InternalTelemetryQuerySource;
}

/** Live Reports from 40 Hosts plus a smaller seeded backfill, so the origin filter has two sides. */
export const fixtureReports = (): ReadonlyArray<TelemetryReport> => [
  ...generateTelemetryFixtures({ seed: 1380, days: 30, hosts: 40, origin: "live" }),
  ...generateTelemetryFixtures({ seed: 7, days: 30, hosts: 16, origin: "seed" }),
];

export const fixtureSources = (reports: ReadonlyArray<TelemetryReport>): Sources => ({
  kind: "fixtures",
  query: createFixtureQuerySource(reports),
  internal: createFixtureInternalQuerySource(reports),
});

type AxiomConfigDraft = { -readonly [K in keyof AxiomQueryConfig]: AxiomQueryConfig[K] };

let cachedFixtures: Sources | undefined;

export function sourcesFromEnv(env: AdminEnv, fetcher: TelemetryFetcher): Sources | null {
  const token = env.TELEMETRY_AXIOM_QUERY_TOKEN;
  const dataset = env.TELEMETRY_AXIOM_DATASET;

  if (token !== undefined && token !== "" && dataset !== undefined && dataset !== "") {
    const config: AxiomConfigDraft = { token, dataset, fetch: fetcher };

    if (env.AXIOM_QUERY_DOMAIN !== undefined) config.domain = env.AXIOM_QUERY_DOMAIN;

    if (env.AXIOM_ORG_ID !== undefined) config.orgId = env.AXIOM_ORG_ID;

    return {
      kind: "axiom",
      query: createAxiomQuerySource(config),
      internal: createAxiomInternalQuerySource(config),
    };
  }

  if (env.NODE_ENV === "production" && env.TELEMETRY_FIXTURES !== "1") return null;

  cachedFixtures ??= fixtureSources(fixtureReports());

  return cachedFixtures;
}
