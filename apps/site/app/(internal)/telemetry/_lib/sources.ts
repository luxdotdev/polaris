/** Axiom for production; deterministic fixtures for development, tests and opt-in previews. */
import { createHash } from "node:crypto";
import {
  generateTelemetryFixtures,
  isHourlyReport,
  type TelemetryReport,
} from "@polaris/telemetry";
import {
  type AxiomQueryConfig,
  type BreakdownDimension,
  type BudgetHistogramsRow,
  type CrashCountRow,
  type CrashDimension,
  type CrashesBy,
  type ErrorBreakdownRow,
  type FeatureAdoptionRow,
  type InternalTelemetryQuerySource,
  type LatencyDimension,
  type LatencyHistogramsRow,
  type OnboardingFunnelRow,
  type ModelShareBySessionStartRow,
  type ReportingHostsRow,
  type StoredCrash,
  type TelemetryFetcher,
  type TelemetryQuerySource,
  type TelemetryQueryFilter,
  createAxiomCrashesBy,
  createAxiomInternalQuerySource,
  createAxiomQuerySource,
  createAxiomModelShareBySessionStart,
  createFixtureCrashesBy,
  createFixtureInternalQuerySource,
  createFixtureQuerySource,
} from "@polaris/telemetry/query";
import type { AdminEnv } from "../../../../lib/telemetry/adminSession";
import { cacheAggregate, dashboardWindowEnd } from "./aggregateCache";
import { toQueryFilter, type DashboardFilters } from "./filters";

export interface Sources {
  readonly kind: "axiom" | "fixtures";
  readonly query: Pick<TelemetryQuerySource, "featureAdoption" | "onboardingFunnel"> & {
    readonly dailyModelShare: (
      filter: TelemetryQueryFilter
    ) => Promise<ReadonlyArray<ModelShareBySessionStartRow>>;
  };
  readonly internal: InternalTelemetryQuerySource;
  readonly crashesBy: CrashesBy;
}

/** Live Reports from 40 Hosts plus a smaller seeded backfill, so the origin filter has two sides. */
export const fixtureReports = (): ReadonlyArray<TelemetryReport> => [
  ...generateTelemetryFixtures({ seed: 1380, days: 30, hosts: 40, origin: "live" }),
  ...generateTelemetryFixtures({ seed: 7, days: 30, hosts: 16, origin: "seed" }),
];

const fixtureCrashes = (reports: ReadonlyArray<TelemetryReport>): ReadonlyArray<StoredCrash> =>
  reports.flatMap((report, i): ReadonlyArray<StoredCrash> =>
    isHourlyReport(report) && report.origin === "live" && i % 130 === 0
      ? [
          {
            hour: report.hour,
            installationId: report.installationId,
            reportId: `fixture-${i}`,
            appVersion: report.appVersion,
            processKind: report.processKind,
            channel: report.channel,
            performanceClass: report.environment.performanceClass,
            tag: i % 3 === 0 ? "crash-native-signal" : "crash-uncaught",
          },
        ]
      : []
  );

export const fixtureSources = (
  reports: ReadonlyArray<TelemetryReport>,
  crashes: ReadonlyArray<StoredCrash> = []
): Sources => ({
  kind: "fixtures",
  query: createFixtureQuerySource(reports),
  internal: createFixtureInternalQuerySource(reports),
  crashesBy: createFixtureCrashesBy(reports, crashes),
});

const cachedModelShare = cacheAggregate<ReadonlyArray<ModelShareBySessionStartRow>>();

const cachedAdoption = cacheAggregate<ReadonlyArray<FeatureAdoptionRow>>();

const cachedFunnel = cacheAggregate<ReadonlyArray<OnboardingFunnelRow>>();

const cachedLatency = cacheAggregate<ReadonlyArray<LatencyHistogramsRow>, LatencyDimension>();

const cachedBudgets = cacheAggregate<ReadonlyArray<BudgetHistogramsRow>, BreakdownDimension>();

const cachedErrors = cacheAggregate<ReadonlyArray<ErrorBreakdownRow>, BreakdownDimension>();

const cachedHosts = cacheAggregate<ReadonlyArray<ReportingHostsRow>, BreakdownDimension>();

const cachedCrashes = cacheAggregate<ReadonlyArray<CrashCountRow>, CrashDimension>();

const axiomSources = (config: AxiomQueryConfig, crashDataset: string): Sources => {
  const query = createAxiomQuerySource(config);
  const internal = createAxiomInternalQuerySource(config);
  const dailyModelShare = createAxiomModelShareBySessionStart(config);
  const crashesBy = createAxiomCrashesBy({ ...config, dataset: crashDataset });

  const key = createHash("sha256")
    .update(
      JSON.stringify([config.dataset, crashDataset, config.domain, config.orgId, config.token])
    )
    .digest("hex");

  return {
    kind: "axiom",
    query: {
      dailyModelShare: (filter) =>
        cachedModelShare(key, filter, null, () => dailyModelShare(filter)),
      featureAdoption: (filter) =>
        cachedAdoption(key, filter, null, () => query.featureAdoption(filter)),
      onboardingFunnel: (filter) =>
        cachedFunnel(key, filter, null, () => query.onboardingFunnel(filter)),
    },
    internal: {
      latencyBy: (filter, by) =>
        cachedLatency(key, filter, by, () => internal.latencyBy(filter, by)),
      budgetsBy: (filter, by) =>
        cachedBudgets(key, filter, by, () => internal.budgetsBy(filter, by)),
      errorsBy: (filter, by) => cachedErrors(key, filter, by, () => internal.errorsBy(filter, by)),
      reportingHostsBy: (filter, by) =>
        cachedHosts(key, filter, by, () => internal.reportingHostsBy(filter, by)),
    },
    crashesBy: (filter, by) => cachedCrashes(key, filter, by, () => crashesBy(filter, by)),
  };
};

type AxiomConfigDraft = { -readonly [K in keyof AxiomQueryConfig]: AxiomQueryConfig[K] };

let cachedFixtures: Sources | undefined;

export function sourcesFromEnv(env: AdminEnv, fetcher: TelemetryFetcher): Sources | null {
  const token = env.TELEMETRY_AXIOM_QUERY_TOKEN?.trim();
  const dataset = env.TELEMETRY_AXIOM_DATASET?.trim();

  if (token && dataset) {
    const crashDataset = env.TELEMETRY_AXIOM_CRASH_DATASET?.trim() || "telemetry-crashes";

    const config: AxiomConfigDraft = {
      token,
      dataset,
      fetch: fetcher,
    };

    if (env.AXIOM_QUERY_DOMAIN !== undefined) config.domain = env.AXIOM_QUERY_DOMAIN;

    if (env.AXIOM_ORG_ID !== undefined) config.orgId = env.AXIOM_ORG_ID;

    return axiomSources(config, crashDataset);
  }

  if (env.NODE_ENV === "production" && env.TELEMETRY_FIXTURES !== "1") return null;

  if (cachedFixtures === undefined) {
    const reports = fixtureReports();

    cachedFixtures = fixtureSources(reports, fixtureCrashes(reports));
  }

  return cachedFixtures;
}

/** The query a dashboard runs: live sources share one five-minute window, so their cache is hit. */
export const dashboardQuery = (
  filters: DashboardFilters,
  sources: Sources | null,
  now = Date.now()
): TelemetryQueryFilter => {
  const query = toQueryFilter(filters);

  return sources?.kind === "axiom" ? { ...query, endTime: dashboardWindowEnd(now) } : query;
};
