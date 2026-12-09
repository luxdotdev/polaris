/**
 * Backfill Product Telemetry Reports from existing Daemon SQLite stores (ADR 0142, ENG-1393).
 * Opens `state.sqlite` and `usage.sqlite` strictly read-only, streams through D1's fold,
 * marks Reports `origin: "seed"`, and sends via D2's identity and HTTP transport.
 */
import { existsSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { TelemetryInstallationId } from "@polaris/protocol";
import {
  resolveConsent,
  type TelemetryChannel,
  type TelemetryEnv,
  type TelemetryOffReason,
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
import { Option, Schema } from "effect";
import { polarisHome } from "../../paths.ts";
import { VERSION } from "../../service/platform.ts";
import { daemonTelemetryBuild } from "../consent/index.ts";
import {
  foldStateSqlite,
  type FoldStateSqliteOptions,
  type ReportMetadata,
} from "../rollup/index.ts";
import { identityFiles } from "../send/identity.ts";
import { summarizeSeedReports, type SeedSummary } from "./format.ts";
import { seedLedger, type SeedLedger } from "./ledger.ts";
import { sendSeedReports, type SeedSendOptions } from "./send.ts";

const PLACEHOLDER_ID = TelemetryInstallationId.make("0".repeat(32));

const decodeAppVersion = Schema.decodeUnknownOption(AppVersion);

const decodeOs = Schema.decodeUnknownOption(TelemetryOs);

const decodeArch = Schema.decodeUnknownOption(TelemetryArch);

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
  readonly env?: Pick<TelemetryEnv, "DO_NOT_TRACK" | "POLARIS_TELEMETRY">;
  readonly now?: () => number;
  readonly request?: typeof fetch;
  readonly reportUrl?: string;
  readonly registrationUrl?: string;
  readonly maxRetries?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly signal?: AbortSignal;
}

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

const blockedMessage = (reason: TelemetryOffReason): string =>
  reason === "do-not-track"
    ? "Refused: DO_NOT_TRACK is set. Unset DO_NOT_TRACK to seed Product Telemetry."
    : "Refused: POLARIS_TELEMETRY disables telemetry in this environment.";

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

  return foldStateSqlite(stateDbPath, meta, foldOpts satisfies FoldStateSqliteOptions);
};

interface MutableSendOptions {
  identity: ReturnType<typeof identityFiles>;
  ledger: SeedLedger;
  now: () => number;
  request?: typeof fetch;
  reportUrl?: string;
  registrationUrl?: string;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

const buildSendOptions = (
  identity: ReturnType<typeof identityFiles>,
  ledger: SeedLedger,
  now: () => number,
  options: SeedTelemetryOptions
): SeedSendOptions => {
  const sendOpts: MutableSendOptions = { identity, ledger, now };

  if (options.request !== undefined) sendOpts.request = options.request;

  if (options.reportUrl !== undefined) sendOpts.reportUrl = options.reportUrl;

  if (options.registrationUrl !== undefined) sendOpts.registrationUrl = options.registrationUrl;

  if (options.maxRetries !== undefined) sendOpts.maxRetries = options.maxRetries;

  if (options.sleep !== undefined) sendOpts.sleep = options.sleep;

  if (options.signal !== undefined) sendOpts.signal = options.signal;

  return sendOpts;
};

const checkEnvironmentAndPaths = (
  options: SeedTelemetryOptions,
  version: string,
  channel: TelemetryChannel
):
  | { readonly ok: false; readonly result: SeedTelemetryResult }
  | {
      readonly ok: true;
      readonly home: string;
      readonly stateDbPath: string;
      readonly usageDbPath: string | undefined;
    } => {
  const env: TelemetryEnv = options.env ?? {
    DO_NOT_TRACK: process.env.DO_NOT_TRACK,
    POLARIS_TELEMETRY: process.env.POLARIS_TELEMETRY,
  };

  // Explicit `seed` command bypasses the dev-build lock-off while still honoring DO_NOT_TRACK.
  const consent = resolveConsent(null, env, { channel, isDevelopment: false });

  if (consent.lockedOff && consent.reason !== null) {
    return {
      ok: false,
      result: {
        status: "blocked",
        reason: consent.reason,
        message: blockedMessage(consent.reason),
      },
    };
  }

  const home = options.home ?? polarisHome();
  const stateDbPath = options.stateDbPath ?? join(home, "state.sqlite");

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

  const usage = resolveUsageDbPath(stateDbPath, options.usageDbPath);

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

  if (buildSeedMetadata(PLACEHOLDER_ID, version, channel) === null) {
    return {
      ok: false,
      result: {
        status: "invalid-environment",
        message: `Cannot build Telemetry Report metadata for version "${version}" on ${process.platform}/${process.arch}.`,
      },
    };
  }

  return { ok: true, home, stateDbPath, usageDbPath: usage.path };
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
  const channel = options.channel ?? daemonTelemetryBuild(version).channel;
  const precheck = checkEnvironmentAndPaths(options, version, channel);

  if (!precheck.ok) return precheck.result;

  const telemetryDir = join(precheck.home, "telemetry");
  const identity = identityFiles(telemetryDir, now);
  const existingId = identity.peekId() ?? null;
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

  const ledger = seedLedger(join(telemetryDir, "seeded.json"));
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
    buildSendOptions(identity, ledger, now, options)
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
