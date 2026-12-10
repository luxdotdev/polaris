/**
 * Backfill Product Telemetry Reports from existing Daemon SQLite stores (ADR 0142, ENG-1393).
 * Opens `state.sqlite` and `usage.sqlite` strictly read-only, streams through D1's fold,
 * marks Reports `origin: "seed"`, and sends through `@polaris/telemetry/send` using a dedicated
 * seed Installation ID separate from the Host's live Daemon identity.
 */
import { existsSync, lstatSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { TelemetryInstallationId } from "@polaris/protocol";
import type {
  TelemetryChannel,
  TelemetryEnv,
  TelemetryOffReason,
} from "@polaris/telemetry/consent";
import {
  AppVersion,
  performanceClass,
  TelemetryArch,
  TelemetryOs,
  toUtcHour,
  type HourlyTelemetryReport,
  type UtcHour,
} from "@polaris/telemetry/report";
import { identityFiles, type SenderIdentity, type TelemetryFetch } from "@polaris/telemetry/send";
import { Option, Schema } from "effect";
import { polarisHome } from "../../paths.ts";
import { VERSION } from "../../service/platform.ts";
import { daemonTelemetryBuild } from "../consent/index.ts";
import {
  foldStateSqlite,
  type FoldStateSqliteOptions,
  type ReportMetadata,
} from "../rollup/index.ts";
import { blockedMessage, defaultTelemetryEnv, localSeedBlock, uploadSeedBlock } from "./consent.ts";
import { summarizeSeedReports, type SeedSummary } from "./format.ts";
import { seedLedger, type SeedLedger } from "./ledger.ts";
import { sendSeedReports, type SeedSendOptions } from "./send.ts";

const PLACEHOLDER_ID = TelemetryInstallationId.make("0".repeat(32));

const decodeAppVersion = Schema.decodeUnknownOption(AppVersion);

const decodeOs = Schema.decodeUnknownOption(TelemetryOs);

const decodeArch = Schema.decodeUnknownOption(TelemetryArch);

/** Directory holding the dedicated seed Installation ID, registration state, and seed ledger. */
export const seedTelemetryDir = (home: string): string => join(home, "telemetry", "seed");

export interface SeedTelemetryOptions {
  readonly sinceHour: UtcHour;
  readonly untilHour?: UtcHour;
  readonly dryRun?: boolean;
  readonly home?: string;
  readonly stateDbPath?: string;
  readonly usageDbPath?: string | null;
  readonly batchSize?: number;
  readonly version?: string;
  readonly channel?: TelemetryChannel;
  readonly env?: TelemetryEnv;
  readonly now?: () => number;
  readonly request?: TelemetryFetch;
  readonly reportUrl?: string;
  readonly registrationUrl?: string;
  readonly registrationBudgetMs?: number;
  readonly maxRetries?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly signal?: AbortSignal;
}

export interface PrintSeedIdOptions {
  readonly home?: string;
  readonly env?: TelemetryEnv;
  readonly now?: () => number;
}

export type PrintSeedIdResult =
  | {
      readonly status: "blocked";
      readonly reason: TelemetryOffReason;
      readonly message: string;
    }
  | {
      readonly status: "ok";
      readonly installationId: TelemetryInstallationId;
    };

export type SeedTelemetryResult =
  | {
      readonly status: "blocked";
      readonly reason: TelemetryOffReason;
      readonly message: string;
    }
  | {
      readonly status: "not-found";
      readonly path: string;
      readonly message: string;
    }
  | {
      readonly status: "invalid-environment";
      readonly message: string;
    }
  | {
      readonly status: "dry-run";
      readonly sinceHour: UtcHour;
      readonly untilHour: UtcHour;
      readonly installationId: TelemetryInstallationId | null;
      readonly summary: SeedSummary;
      readonly reports: ReadonlyArray<HourlyTelemetryReport>;
      readonly elapsedMs: number;
    }
  | {
      readonly status: "completed";
      readonly ok: boolean;
      readonly sinceHour: UtcHour;
      readonly untilHour: UtcHour;
      readonly installationId: TelemetryInstallationId | null;
      readonly summary: SeedSummary;
      readonly sent: number;
      readonly skipped: number;
      readonly conflicts: number;
      readonly rejected: number;
      readonly implausible: number;
      readonly failed: number;
      readonly error: string | null;
      readonly elapsedMs: number;
    };

const buildSeedMetadata = (
  installationId: TelemetryInstallationId,
  version: string,
  channel: TelemetryChannel
): ReportMetadata | null => {
  const appVersion = decodeAppVersion(version);
  const os = decodeOs(process.platform === "win32" ? "windows" : process.platform);
  const arch = decodeArch(process.arch);

  if (Option.isNone(appVersion) || Option.isNone(os) || Option.isNone(arch)) return null;

  return {
    installationId,
    channel,
    appVersion: appVersion.value,
    origin: "seed",
    environment: {
      os: os.value,
      arch: arch.value,
      performanceClass: performanceClass({
        cores: availableParallelism(),
        memGB: totalmem() / 2 ** 30,
      }),
      harnesses: [],
    },
  };
};

interface UsageDbResolution {
  readonly path: string | undefined;
  readonly missing: string | null;
}

const resolveUsageDbPath = (
  stateDbPath: string,
  explicitUsageDbPath: string | null | undefined
): UsageDbResolution => {
  if (explicitUsageDbPath === null) return { path: undefined, missing: null };

  if (explicitUsageDbPath !== undefined) {
    return existsSync(explicitUsageDbPath)
      ? { path: explicitUsageDbPath, missing: null }
      : { path: undefined, missing: explicitUsageDbPath };
  }

  const adjacent = join(dirname(stateDbPath), "usage.sqlite");

  return { path: existsSync(adjacent) ? adjacent : undefined, missing: null };
};

interface SeedWindow {
  readonly sinceHour: UtcHour;
  readonly untilHour: UtcHour;
}

const resolveWindow = (
  sinceHour: UtcHour,
  requestedUntil: UtcHour | undefined,
  currentHour: UtcHour
): SeedWindow => {
  // Never seed the in-progress current UTC hour; live telemetry owns it.
  const untilHour =
    requestedUntil !== undefined && requestedUntil < currentHour ? requestedUntil : currentHour;

  return { sinceHour, untilHour };
};

interface MutableFoldOptions {
  sinceHour: UtcHour;
  untilHour: UtcHour;
  usageDbPath?: string;
  batchSize?: number;
}

const foldHistoricReports = (
  stateDbPath: string,
  meta: ReportMetadata,
  window: SeedWindow,
  usageDbPath: string | undefined,
  batchSize: number | undefined
): ReadonlyArray<HourlyTelemetryReport> => {
  if (window.sinceHour >= window.untilHour) return [];

  const foldOpts: MutableFoldOptions = {
    sinceHour: window.sinceHour,
    untilHour: window.untilHour,
  };

  if (usageDbPath !== undefined) foldOpts.usageDbPath = usageDbPath;

  if (batchSize !== undefined) foldOpts.batchSize = batchSize;

  return foldStateSqlite(stateDbPath, meta, foldOpts satisfies FoldStateSqliteOptions).flatMap(
    (report) => {
      if (report.errors.length === 0) return [report];

      const hasMetrics =
        report.usage.length > 0 ||
        report.features.length > 0 ||
        report.onboarding.length > 0 ||
        Object.keys(report.histograms).length > 0;

      // Seeding backfills Usage Metrics only, never Diagnostics.
      return hasMetrics ? [{ ...report, errors: [] }] : [];
    }
  );
};

interface MutableSendOptions {
  identity: SenderIdentity;
  ledger: SeedLedger;
  registrationStatePath: string;
  now: () => number;
  checkConsent: () => string | null;
  request?: TelemetryFetch;
  reportUrl?: string;
  registrationUrl?: string;
  registrationBudgetMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

const buildSendOptions = (
  identity: SenderIdentity,
  ledger: SeedLedger,
  registrationStatePath: string,
  now: () => number,
  options: SeedTelemetryOptions,
  checkConsent: () => string | null
): SeedSendOptions => {
  const sendOpts: MutableSendOptions = {
    identity,
    ledger,
    registrationStatePath,
    now,
    checkConsent,
  };

  if (options.request !== undefined) sendOpts.request = options.request;

  if (options.reportUrl !== undefined) sendOpts.reportUrl = options.reportUrl;

  if (options.registrationUrl !== undefined) sendOpts.registrationUrl = options.registrationUrl;

  if (options.registrationBudgetMs !== undefined) {
    sendOpts.registrationBudgetMs = options.registrationBudgetMs;
  }

  if (options.maxRetries !== undefined) sendOpts.maxRetries = options.maxRetries;

  if (options.sleep !== undefined) sendOpts.sleep = options.sleep;

  if (options.signal !== undefined) sendOpts.signal = options.signal;

  return sendOpts;
};

const checkEnvironmentAndPaths = (
  home: string,
  options: SeedTelemetryOptions,
  version: string,
  channel: TelemetryChannel
):
  | { readonly ok: false; readonly result: SeedTelemetryResult }
  | {
      readonly ok: true;
      readonly stateDbPath: string;
      readonly usageDbPath: string | undefined;
    } => {
  const dryRun = options.dryRun === true;

  const { stateDbPath: stateOverride, usageDbPath: usageOverride } = options;

  if (!dryRun && (stateOverride !== undefined || usageOverride != null)) {
    return {
      ok: false,
      result: {
        status: "invalid-environment",
        message: "Use --state-db and --usage-db only with --dry-run.",
      },
    };
  }

  const stateDbPath = stateOverride ?? join(home, "state.sqlite");

  if (!existsSync(stateDbPath)) {
    return {
      ok: false,
      result: {
        status: "not-found",
        path: stateDbPath,
        message: `Event store not found at ${stateDbPath}.`,
      },
    };
  }

  const usage = resolveUsageDbPath(stateDbPath, usageOverride);

  if (usage.missing !== null) {
    return {
      ok: false,
      result: {
        status: "not-found",
        path: usage.missing,
        message: `Usage database not found at ${usage.missing}.`,
      },
    };
  }

  if (!dryRun) {
    const nonFile = [stateDbPath, usage.path].find(
      (path) => path !== undefined && lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true
    );

    if (nonFile !== undefined) {
      return {
        ok: false,
        result: {
          status: "invalid-environment",
          message: `Live seeding requires a regular database file at ${nonFile}.`,
        },
      };
    }
  }

  if (buildSeedMetadata(PLACEHOLDER_ID, version, channel) === null) {
    return {
      ok: false,
      result: {
        status: "invalid-environment",
        message: `Cannot build Telemetry Report metadata for version "${version}" on ${process.platform}/${process.arch}.`,
      },
    };
  }

  return { ok: true, stateDbPath, usageDbPath: usage.path };
};

/**
 * Loads or generates the dedicated seed Installation ID (separate from the Host's live Daemon ID)
 * without opening SQLite or contacting ingest, so it can be allowlisted before seeding.
 */
export const printSeedInstallationId = async (
  options: PrintSeedIdOptions = {}
): Promise<PrintSeedIdResult> => {
  const reason = localSeedBlock(options.env ?? defaultTelemetryEnv(), daemonTelemetryBuild());

  if (reason !== null) return { status: "blocked", reason, message: blockedMessage(reason) };

  const home = options.home ?? polarisHome();
  const identity = identityFiles(seedTelemetryDir(home), options.now ?? Date.now);
  const keys = await identity.getOrCreate();

  return { status: "ok", installationId: keys.installationId };
};

/**
 * Streams historic Daemon SQLite stores through D1's pure rollup fold into `origin: "seed"`
 * Telemetry Reports, and either summarizes them (`dryRun: true`) or signs and sends them.
 */
export const seedTelemetry = async (
  options: SeedTelemetryOptions
): Promise<SeedTelemetryResult> => {
  const startedAt = performance.now();
  const now = options.now ?? Date.now;
  const version = options.version ?? VERSION;
  const build = daemonTelemetryBuild();
  const channel = options.channel ?? build.channel;
  const env = options.env ?? defaultTelemetryEnv();
  const home = options.home ?? polarisHome();
  const checkUpload = () => uploadSeedBlock(home, env, build);
  const reason = options.dryRun === true ? localSeedBlock(env, build) : checkUpload();

  if (reason !== null) return { status: "blocked", reason, message: blockedMessage(reason) };

  const precheck = checkEnvironmentAndPaths(home, options, version, channel);

  if (!precheck.ok) return precheck.result;

  const seedDir = seedTelemetryDir(home);
  const identity = identityFiles(seedDir, now);
  const existingId = (await identity.peekId()) ?? null;
  const meta = buildSeedMetadata(existingId ?? PLACEHOLDER_ID, version, channel)!;

  const nowMs = now();
  const window = resolveWindow(options.sinceHour, options.untilHour, toUtcHour(nowMs));

  const reports = foldHistoricReports(
    precheck.stateDbPath,
    meta,
    window,
    precheck.usageDbPath,
    options.batchSize
  );

  const ledger = seedLedger(join(seedDir, "seeded.json"));
  const alreadySeeded = existingId === null ? new Set<UtcHour>() : ledger.hoursFor(existingId);
  const summary = summarizeSeedReports(reports, alreadySeeded, nowMs);

  if (options.dryRun === true) {
    return {
      status: "dry-run",
      sinceHour: window.sinceHour,
      untilHour: window.untilHour,
      installationId: existingId,
      summary,
      reports,
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  }

  if (summary.pending === 0) {
    return {
      status: "completed",
      ok: true,
      sinceHour: window.sinceHour,
      untilHour: window.untilHour,
      installationId: existingId,
      summary,
      sent: 0,
      skipped: summary.alreadySeeded,
      conflicts: 0,
      rejected: 0,
      implausible: summary.implausible,
      failed: 0,
      error: null,
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  }

  const sendResult = await sendSeedReports(
    reports,
    buildSendOptions(identity, ledger, join(seedDir, "registration.json"), now, options, () => {
      const blocked = checkUpload();

      return blocked === null ? null : blockedMessage(blocked);
    })
  );

  return {
    status: "completed",
    ok: sendResult.error === null && sendResult.rejected === 0 && sendResult.failed === 0,
    sinceHour: window.sinceHour,
    untilHour: window.untilHour,
    installationId: sendResult.installationId,
    summary,
    sent: sendResult.sent,
    skipped: sendResult.skipped,
    conflicts: sendResult.conflicts,
    rejected: sendResult.rejected,
    implausible: sendResult.implausible,
    failed: sendResult.failed,
    error: sendResult.error,
    elapsedMs: Math.round(performance.now() - startedAt),
  };
};
