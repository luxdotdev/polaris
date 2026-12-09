/**
 * Deterministic seeded synthetic TelemetryReport generator (ENG-1382).
 * Produces realistic hourly rollup and daily heartbeat Reports across 30 days x N Hosts
 * for dashboards (`/stats`, internal views) and test suites.
 */
import { TelemetryInstallationId } from "@polaris/protocol";
import { TELEMETRY_SCHEMA_VERSION } from "./constants.ts";
import type { TelemetryChannel } from "./consent.ts";
import {
  emptyHistogram,
  HISTOGRAM_SPECS,
  recordHistogramSample,
  type FixedHistogram,
} from "./histograms.ts";
import type { TelemetryHarness, TelemetryModel } from "./models.ts";
import type { PerformanceClass } from "./performanceClass.ts";
import {
  toUtcHour,
  type AgentUsageEntry,
  type ErrorCounter,
  type ErrorTag,
  type FeatureCounter,
  type FeatureKey,
  type HarnessVersionEntry,
  type HeartbeatTelemetryReport,
  type HourlyTelemetryReport,
  type OnboardingMilestone,
  type SessionStartKind,
  type TelemetryArch,
  type TelemetryOrigin,
  type TelemetryOs,
  type TelemetryReport,
  type UtcHour,
} from "./schema.ts";

export interface FixtureOptions {
  /** Deterministic PRNG seed (default `1380`). */
  readonly seed?: number;
  /** Number of days to generate ending at `endHour` (default `30`). */
  readonly days?: number;
  /** Number of distinct simulated Hosts (default `40`). */
  readonly hosts?: number;
  /** Final UTC hour boundary, ISO-8601 (default `"2026-12-09T00:00:00Z"`). */
  readonly endHour?: UtcHour;
  /** Include daily idle Daemon heartbeat reports (default `true`). */
  readonly includeHeartbeats?: boolean;
  /** Include Client (Desktop/Mobile) hourly reports alongside Daemon reports (default `true`). */
  readonly includeClients?: boolean;
  /** Report origin tag (default `"live"`). */
  readonly origin?: TelemetryOrigin;
}

const HOUR_MS = 60 * 60 * 1000;

const DAY_MS = 24 * HOUR_MS;

const DEFAULT_END_HOUR: UtcHour = "2026-12-09T00:00:00Z";

interface Prng {
  readonly next: () => number;
  readonly int: (min: number, max: number) => number;
  readonly pick: <T>(items: ReadonlyArray<T>) => T;
  readonly weighted: <T>(items: ReadonlyArray<readonly [T, number]>) => T;
}

/** Mulberry32 deterministic PRNG — pure JS, Hermes-safe. */
const createPrng = (seed: number): Prng => {
  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);

    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };

  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));

  const pick = <T>(items: ReadonlyArray<T>): T => {
    const selected = items[Math.floor(next() * items.length)];

    if (selected === undefined) throw new Error("Cannot pick from empty array");

    return selected;
  };

  const weighted = <T>(items: ReadonlyArray<readonly [T, number]>): T => {
    const total = items.reduce((sum, [, weight]) => sum + weight, 0);
    let cursor = next() * total;

    for (const [item, weight] of items) {
      cursor -= weight;

      if (cursor <= 0) return item;
    }

    const fallback = items[items.length - 1]?.[0];

    if (fallback === undefined) throw new Error("Cannot pick from empty weighted array");

    return fallback;
  };

  return { next, int, pick, weighted };
};

const makeInstallationId = (rng: Prng): TelemetryInstallationId => {
  const hexChars = "0123456789abcdef";
  let out = "";

  for (let i = 0; i < 32; i += 1) {
    out += hexChars[Math.floor(rng.next() * 16)] ?? "0";
  }

  return TelemetryInstallationId.make(out);
};

interface ModelProfile {
  readonly harness: TelemetryHarness;
  readonly model: TelemetryModel;
  readonly medianTps: number;
  readonly medianTtftMs: number;
  readonly weight: number;
}

const MODEL_PROFILES: ReadonlyArray<ModelProfile> = [
  { harness: "claude", model: "claude-opus-5-5", medianTps: 68, medianTtftMs: 780, weight: 32 },
  { harness: "codex", model: "gpt-6.2-sol", medianTps: 112, medianTtftMs: 520, weight: 26 },
  {
    harness: "antigravity",
    model: "gemini-4-neon",
    medianTps: 145,
    medianTtftMs: 410,
    weight: 18,
  },
  { harness: "claude", model: "claude-sonnet-5-5", medianTps: 94, medianTtftMs: 490, weight: 11 },
  { harness: "fx", model: "gpt-6.2-astra", medianTps: 84, medianTtftMs: 920, weight: 6 },
  { harness: "claude", model: "claude-fable-5-1", medianTps: 56, medianTtftMs: 1_150, weight: 4 },
  {
    harness: "opencode",
    model: "deepseek-v4-pro",
    medianTps: 72,
    medianTtftMs: 1_300,
    weight: 2,
  },
  { harness: "opencode", model: "custom", medianTps: 45, medianTtftMs: 1_600, weight: 1 },
];

const SESSION_START_WEIGHTS: ReadonlyArray<readonly [SessionStartKind, number]> = [
  ["interactive", 55],
  ["constellation-worker", 25],
  ["reviewer", 9],
  ["loop-sweep", 5],
  ["remote-agent", 4],
  ["extension", 2],
];

const FEATURE_POOL: ReadonlyArray<FeatureKey> = [
  "orchestrator",
  "review",
  "editor",
  "constellation",
  "data",
  "traces",
  "requests",
  "visualizations",
  "browser",
  "command-palette",
  "mission-control",
  "terminal",
];

const ERROR_POOL: ReadonlyArray<ErrorTag> = [
  "harness-timeout",
  "harness-rate-limited",
  "rpc-timeout",
  "git-error",
  "lsp-error",
  "relay-disconnected",
];

const HARNESS_VERSIONS: Readonly<Record<TelemetryHarness, string>> = {
  claude: "2.1.283",
  codex: "0.158.0",
  opencode: "2.4.3",
  antigravity: "1.5.21",
  copilot: "1.0.89",
  cursor: "2026.12.01",
  fx: "0.0.18",
  muse: "1.4.28",
  custom: "",
};

interface HostProfile {
  readonly daemonId: TelemetryInstallationId;
  readonly clientId: TelemetryInstallationId;
  readonly os: TelemetryOs;
  readonly arch: TelemetryArch;
  readonly performanceClass: PerformanceClass;
  readonly channel: TelemetryChannel;
  readonly appVersion: string;
  readonly primaryModel: ModelProfile;
  readonly secondaryModel: ModelProfile;
  readonly harnesses: ReadonlyArray<HarnessVersionEntry>;
  readonly timezoneOffsetHours: number;
}

const createHostProfile = (rng: Prng): HostProfile => {
  const os = rng.weighted<TelemetryOs>([
    ["darwin", 60],
    ["linux", 30],
    ["windows", 10],
  ]);

  const arch: TelemetryArch =
    os === "darwin"
      ? "arm64"
      : rng.weighted<TelemetryArch>([
          ["x64", 65],
          ["arm64", 35],
        ]);

  const perfClass = rng.weighted<PerformanceClass>([
    ["high", 45],
    ["mid", 40],
    ["low", 15],
  ]);

  const channel = rng.weighted<TelemetryChannel>([
    ["stable", 78],
    ["nightly", 22],
  ]);

  const appVersion = channel === "nightly" ? "0.15.0-nightly.20261208" : "0.14.0";

  const weightedModels = MODEL_PROFILES.map((p) => [p, p.weight] as const);
  const primaryModel = rng.weighted(weightedModels);
  const secondaryModel = rng.weighted(weightedModels);

  const uniqueHarnesses = new Set<TelemetryHarness>([primaryModel.harness, secondaryModel.harness]);

  const harnesses: Array<HarnessVersionEntry> = [...uniqueHarnesses].map((harness) => ({
    harness,
    version: HARNESS_VERSIONS[harness],
  }));

  return {
    daemonId: makeInstallationId(rng),
    clientId: makeInstallationId(rng),
    os,
    arch,
    performanceClass: perfClass,
    channel,
    appVersion,
    primaryModel,
    secondaryModel,
    harnesses,
    timezoneOffsetHours: rng.int(-8, 8),
  };
};

const sampleHistogram = (
  rng: Prng,
  bounds: ReadonlyArray<number>,
  center: number,
  spread: number,
  samples: number
): FixedHistogram => {
  let hist = emptyHistogram(bounds);

  for (let i = 0; i < samples; i += 1) {
    const jitter = (rng.next() + rng.next() - 1) * spread;
    const value = Math.max(0.5, center + jitter);

    hist = recordHistogramSample(hist, bounds, value);
  }

  return hist;
};

const buildUsageEntry = (
  rng: Prng,
  profile: ModelProfile,
  sessionStart: SessionStartKind,
  turns: number
): AgentUsageEntry => {
  const outputTokens = turns * rng.int(400, 1_800);
  const inputTokens = turns * rng.int(1_200, 6_000);
  const cacheReadTokens = turns * rng.int(8_000, 45_000);
  const cacheWriteTokens = turns * rng.int(500, 3_500);
  const generationMs = Math.max(500, Math.round((outputTokens / profile.medianTps) * 1_000));

  return {
    harness: profile.harness,
    model: profile.model,
    sessionStart,
    turns,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    generationMs,
    ttftMs: sampleHistogram(
      rng,
      HISTOGRAM_SPECS.ttftMs.bounds,
      profile.medianTtftMs,
      profile.medianTtftMs * 0.45,
      turns
    ),
    tokensPerSec: sampleHistogram(
      rng,
      HISTOGRAM_SPECS.tokensPerSec.bounds,
      profile.medianTps,
      profile.medianTps * 0.25,
      turns
    ),
    turnDurationMs: sampleHistogram(
      rng,
      HISTOGRAM_SPECS.turnDurationMs.bounds,
      25_000,
      20_000,
      turns
    ),
  };
};

const DAEMON_MEM_CENTER: Readonly<Record<PerformanceClass, number>> = {
  low: 110,
  mid: 190,
  high: 280,
};

const CLIENT_BUDGET_CENTERS: Readonly<
  Record<PerformanceClass, { readonly ws: number; readonly frame: number; readonly mem: number }>
> = {
  low: { ws: 85, frame: 13, mem: 340 },
  mid: { ws: 48, frame: 8, mem: 540 },
  high: { ws: 28, frame: 5.5, mem: 680 },
};

const buildDaemonHourly = (
  rng: Prng,
  host: HostProfile,
  hour: UtcHour,
  origin: TelemetryOrigin,
  dayIndex: number
): HourlyTelemetryReport => {
  const primaryStart = rng.weighted(SESSION_START_WEIGHTS);
  const primaryTurns = rng.int(2, 12);

  const usage: Array<AgentUsageEntry> = [
    buildUsageEntry(rng, host.primaryModel, primaryStart, primaryTurns),
  ];

  const secondarySameKey =
    host.secondaryModel.harness === host.primaryModel.harness &&
    host.secondaryModel.model === host.primaryModel.model;

  if (!secondarySameKey && rng.next() < 0.45) {
    usage.push(
      buildUsageEntry(rng, host.secondaryModel, rng.weighted(SESSION_START_WEIGHTS), rng.int(1, 6))
    );
  }

  const features: Array<FeatureCounter> = [];

  for (const feature of FEATURE_POOL) {
    if (rng.next() < 0.25) features.push({ feature, count: rng.int(1, 15) });
  }

  const errors: Array<ErrorCounter> = [];

  if (rng.next() < 0.12) {
    errors.push({ tag: rng.pick(ERROR_POOL), count: rng.int(1, 3) });
  }

  const onboarding: Array<OnboardingMilestone> = [];

  if (dayIndex === 0)
    onboarding.push(
      "installed",
      "first-host",
      "first-workspace",
      "first-session",
      "first-turn-completed"
    );
  else if (dayIndex === 1 && rng.next() < 0.72) onboarding.push("returned-second-day");

  const memCenter = DAEMON_MEM_CENTER[host.performanceClass];

  return {
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    kind: "hourly",
    installationId: host.daemonId,
    processKind: "daemon",
    channel: host.channel,
    appVersion: host.appVersion,
    hour,
    origin,
    environment: {
      os: host.os,
      arch: host.arch,
      performanceClass: host.performanceClass,
      harnesses: host.harnesses,
    },
    histograms: {
      ttftMs: sampleHistogram(
        rng,
        HISTOGRAM_SPECS.ttftMs.bounds,
        host.primaryModel.medianTtftMs,
        350,
        primaryTurns
      ),
      tokensPerSec: sampleHistogram(
        rng,
        HISTOGRAM_SPECS.tokensPerSec.bounds,
        host.primaryModel.medianTps,
        22,
        primaryTurns
      ),
      turnDurationMs: sampleHistogram(
        rng,
        HISTOGRAM_SPECS.turnDurationMs.bounds,
        24_000,
        18_000,
        primaryTurns
      ),
      memoryMb: sampleHistogram(rng, HISTOGRAM_SPECS.memoryMb.bounds, memCenter, 45, 12),
      cpuPct: sampleHistogram(rng, HISTOGRAM_SPECS.cpuPct.bounds, 12, 10, 12),
      eventLoopLagMs: sampleHistogram(rng, HISTOGRAM_SPECS.eventLoopLagMs.bounds, 4, 3, 12),
    },
    usage,
    features,
    onboarding,
    errors,
    idleWakeups: rng.int(0, 6),
    storeSizeMb: rng.int(12, 420),
  };
};

const buildClientHourly = (
  rng: Prng,
  host: HostProfile,
  hour: UtcHour,
  origin: TelemetryOrigin
): HourlyTelemetryReport => {
  const centers = CLIENT_BUDGET_CENTERS[host.performanceClass];

  return {
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    kind: "hourly",
    installationId: host.clientId,
    processKind: "client",
    channel: host.channel,
    appVersion: host.appVersion,
    hour,
    origin,
    environment: {
      os: host.os,
      arch: host.arch,
      performanceClass: host.performanceClass,
      harnesses: [],
      hostCountBucket: rng.weighted([
        ["1", 55],
        ["2-3", 32],
        ["4-7", 10],
        ["8+", 3],
      ]),
      thirdPartyExtensionCount: rng.int(0, 3),
    },
    histograms: {
      workspaceSwitchMs: sampleHistogram(
        rng,
        HISTOGRAM_SPECS.workspaceSwitchMs.bounds,
        centers.ws,
        18,
        rng.int(3, 12)
      ),
      frameBudgetMs: sampleHistogram(
        rng,
        HISTOGRAM_SPECS.frameBudgetMs.bounds,
        centers.frame,
        2.5,
        600
      ),
      memoryMb: sampleHistogram(rng, HISTOGRAM_SPECS.memoryMb.bounds, centers.mem, 90, 12),
      cpuPct: sampleHistogram(rng, HISTOGRAM_SPECS.cpuPct.bounds, 18, 12, 12),
    },
    usage: [],
    features: [{ feature: rng.pick(FEATURE_POOL), count: rng.int(1, 20) }],
    onboarding: [],
    errors: [],
    droppedFrames: rng.int(0, 14),
    longTasks: rng.int(0, 5),
  };
};

const buildHeartbeat = (
  rng: Prng,
  host: HostProfile,
  hour: UtcHour,
  origin: TelemetryOrigin
): HeartbeatTelemetryReport => ({
  schemaVersion: TELEMETRY_SCHEMA_VERSION,
  kind: "heartbeat",
  installationId: host.daemonId,
  processKind: "daemon",
  channel: host.channel,
  appVersion: host.appVersion,
  hour,
  origin,
  environment: {
    os: host.os,
    arch: host.arch,
    performanceClass: host.performanceClass,
    harnesses: host.harnesses,
  },
  idleWakeups: rng.int(0, 3),
  memoryMb: sampleHistogram(rng, HISTOGRAM_SPECS.memoryMb.bounds, 72, 16, 4),
});

interface HostDayParams {
  readonly rng: Prng;
  readonly host: HostProfile;
  readonly day: number;
  readonly dayStartMs: number;
  readonly includeHeartbeats: boolean;
  readonly includeClients: boolean;
  readonly origin: TelemetryOrigin;
}

const generateHostDayReports = (params: HostDayParams, out: Array<TelemetryReport>) => {
  const { rng, host, day, dayStartMs, includeHeartbeats, includeClients, origin } = params;

  if (rng.next() >= 0.78) {
    if (includeHeartbeats) {
      out.push(buildHeartbeat(rng, host, toUtcHour(dayStartMs + 4 * HOUR_MS), origin));
    }

    return;
  }

  const activeHours = rng.int(1, 3);
  const baseLocalHour = rng.int(9, 14);

  for (let slot = 0; slot < activeHours; slot += 1) {
    const utcHourOffset = (((baseLocalHour + slot * 2 - host.timezoneOffsetHours) % 24) + 24) % 24;
    const hour = toUtcHour(dayStartMs + utcHourOffset * HOUR_MS);

    out.push(buildDaemonHourly(rng, host, hour, origin, day));

    if (includeClients && slot === 0 && rng.next() < 0.7) {
      out.push(buildClientHourly(rng, host, hour, origin));
    }
  }
};

/** Generates realistic, schema-valid synthetic Telemetry Reports for `days` x `hosts`. */
export const generateTelemetryFixtures = (
  options?: FixtureOptions
): ReadonlyArray<TelemetryReport> => {
  const seed = options?.seed ?? 1380;
  const days = options?.days ?? 30;
  const hostCount = options?.hosts ?? 40;
  const endHour = options?.endHour ?? DEFAULT_END_HOUR;
  const includeHeartbeats = options?.includeHeartbeats ?? true;
  const includeClients = options?.includeClients ?? true;
  const origin = options?.origin ?? "live";

  const rng = createPrng(seed);
  const endMs = Date.parse(endHour);
  const startMs = endMs - days * DAY_MS;

  const hosts: Array<HostProfile> = Array.from({ length: hostCount }, () => createHostProfile(rng));
  const reports: Array<TelemetryReport> = [];

  for (let day = 0; day < days; day += 1) {
    const dayStartMs = startMs + day * DAY_MS;

    for (const host of hosts) {
      generateHostDayReports(
        { rng, host, day, dayStartMs, includeHeartbeats, includeClients, origin },
        reports
      );
    }
  }

  return reports;
};
