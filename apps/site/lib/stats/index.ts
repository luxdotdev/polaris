/**
 * /stats data (ENG-1390): Axiom when the stats query token is set; seeded fixtures in development
 * and tests; nothing in production without credentials.
 */
import { bundledPrices } from "@polaris/client/usage";
import { generateTelemetryFixtures } from "@polaris/telemetry/fixtures";
import { type AxiomQueryConfig, TelemetryQueryError } from "@polaris/telemetry/query";
import { deployment, emit, type ErrorInfo, errorInfo } from "../log";
import { axiomActiveHosts, axiomSnapshotSource, yesterday } from "./axiom";
import { PUBLIC_STATS } from "./floor";
import { statsGateOpen } from "./gate";
import { reportRecordSource, type StatsRecordSource, type StatsSource } from "./records";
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
  readonly TELEMETRY_AXIOM_QUERY_TOKEN?: string;
  readonly TELEMETRY_AXIOM_DATASET?: string;
  readonly AXIOM_QUERY_DOMAIN?: string;
  readonly AXIOM_ORG_ID?: string;
  readonly NODE_ENV?: string;
}

type AxiomConfigDraft = { -readonly [K in keyof AxiomQueryConfig]: AxiomQueryConfig[K] };

const axiomConfig = (env: StatsEnv): AxiomQueryConfig | null => {
  const token = env.TELEMETRY_AXIOM_QUERY_TOKEN?.trim();
  const dataset = env.TELEMETRY_AXIOM_DATASET?.trim();

  if (!token || !dataset) return null;
  const domain = env.AXIOM_QUERY_DOMAIN?.trim();
  const orgId = env.AXIOM_ORG_ID?.trim();

  const config: AxiomConfigDraft = {
    token,
    dataset,
    fetch: (url, init) => fetch(url, init),
  };

  if (domain) config.domain = domain;

  if (orgId) config.orgId = orgId;

  return config;
};

export interface StatsData {
  readonly source: StatsSource;
  /** Synthetic fixtures, labelled as such wherever they show. */
  readonly sample: boolean;
}

/** Where figures come from: Axiom when configured, fixtures outside production, else nowhere. */
export const statsData = (origin: StatsOrigin, env: StatsEnv = process.env): StatsData | null => {
  const config = axiomConfig(env);

  if (config !== null) return { source: axiomSnapshotSource(config), sample: false };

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

const logPublicSourceFailure = (
  operation: "snapshot" | "nav_gate",
  error: ErrorInfo,
  queryError: TelemetryQueryError | null
): void => {
  void emit(
    {
      ...deployment(process.env),
      _time: new Date().toISOString(),
      event: "public_stats_source_failed",
      operation,
      outcome: "error",
      error,
      reason: queryError?.reason ?? null,
      upstream_status: queryError?.status ?? null,
    },
    "error",
    process.env
  );
};

const dailyPublicRead = <A>(
  operation: "snapshot" | "nav_gate",
  load: (now: Date, env: StatsEnv, config: AxiomQueryConfig | null) => Promise<A>
) => {
  let cached: { readonly key: string; readonly result: Promise<A> } | null = null;

  return (): Promise<A> => {
    const env = process.env;
    const now = new Date();
    const config = axiomConfig(env);

    const key = JSON.stringify([
      now.toISOString().slice(0, 10),
      env.NODE_ENV,
      config?.dataset,
      config?.domain,
      config?.orgId,
    ]);

    if (cached?.key === key) return cached.result;

    const result = load(now, env, config).catch((error) => {
      const queryError = error instanceof TelemetryQueryError ? error : null;

      if (cached?.result === result) cached = null;
      logPublicSourceFailure(operation, errorInfo(error), queryError);
      throw error;
    });

    cached = { key, result };

    return result;
  };
};

/** The public options' snapshot before the gate, also read by the internal preview. */
export const publicSnapshot = dailyPublicRead("snapshot", (_now, env) =>
  statsSnapshotFor(PUBLIC_STATS, env)
);

/** Public pages and downloads fail closed when their source cannot supply figures. */
export const publicStats = (): Promise<PublicStats> =>
  publicSnapshot().then(publicStatsFrom, () => ({ available: false }));

const fixtureHostsOnLatestDay = async (): Promise<number> => {
  const source = fixtureSource("live");
  const day = await source.latestDay();
  const { environment } = await source.records({ first: day, last: day });

  return new Set(environment.map(({ host }) => host)).size;
};

const navGate = dailyPublicRead("nav_gate", async (now, env, config) => {
  if (config === null && env.NODE_ENV === "production") return false;

  const latestDayHosts =
    config === null
      ? await fixtureHostsOnLatestDay()
      : await axiomActiveHosts(config, yesterday(now), "live");

  return statsGateOpen({ origin: "live", latestDayHosts });
});

/** The site-wide nav checks only the last complete day's eligible live Host count. */
export const publicNavGateOpen = (): Promise<boolean> => navGate().catch(() => false);
