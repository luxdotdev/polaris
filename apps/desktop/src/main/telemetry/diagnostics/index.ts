/**
 * Desktop main-process Product Telemetry Diagnostics: scrubbed crash reports and opt-in CPU Profiles
 * (ADR 0142, ENG-1386).
 */
import { join } from "node:path";
import type { ProductTelemetrySettings } from "@polaris/protocol";
import {
  resolveConsent,
  type PerformanceClass,
  type ProfileId,
  type ResolvedConsent,
  type TelemetryBuildContext,
  type TelemetryChannel,
  type TelemetryEnv,
  type UtcHour,
} from "@polaris/telemetry";
import type { CrashSink } from "../../crashes/index.ts";
import type { InternetFetch } from "../../net.ts";
import {
  createDesktopCrashDiagnostics,
  type DesktopCrashDiagnosticsOptions,
  type DesktopRejectionValue,
} from "./crash.ts";
import { desktopIdentityFiles, type DesktopIdentityProvider } from "./files.ts";
import {
  createDesktopProfileDiagnostics,
  type DesktopBudgetSample,
  type DesktopProfileBudgets,
  type DesktopProfileCaptureFn,
  type DesktopProfileDiagnosticsOptions,
  type DesktopProfileResult,
} from "./profile.ts";

export {
  desktopIdentityFiles,
  postTelemetryJson,
  readPrivateFile,
  replacePrivateFile,
  type DesktopIdentityProvider,
  type TelemetryPostResult,
} from "./files.ts";

export {
  buildMainCrashReport,
  cleanRelativeFile,
  crashReportFromEntry,
  currentDesktopPerformanceClass,
  EXTERNAL_CRASH_FRAME,
  mapDesktopLocation,
  MAX_CRASH_FRAMES,
  RawDesktopCpuProfile,
  sanitizeFunctionName,
  scrubDesktopCpuProfile,
  scrubDesktopStack,
  type DesktopCrashMeta,
  type MainCrashInput,
  type MappedLocation,
  type ScrubbedDesktopCallFrame,
  type ScrubbedDesktopCpuNode,
  type ScrubbedDesktopCpuProfile,
} from "./scrub.ts";

export {
  createDesktopCrashDiagnostics,
  type DesktopCrashDiagnostics,
  type DesktopCrashDiagnosticsOptions,
  type DesktopRejectionValue,
} from "./crash.ts";

export {
  captureDesktopInspectorProfile,
  createDesktopProfileDiagnostics,
  DEFAULT_DESKTOP_PROFILE_BUDGETS,
  isDesktopBudgetExceeded,
  type DesktopBudgetMetric,
  type DesktopBudgetSample,
  type DesktopProfileBudgets,
  type DesktopProfileCaptureFn,
  type DesktopProfileDiagnostics,
  type DesktopProfileDiagnosticsOptions,
  type DesktopProfileResult,
} from "./profile.ts";

/** Computes the Desktop App's telemetry build context (development builds are always locked off). */
export const desktopTelemetryBuild = (options: {
  readonly version: string;
  readonly channel?: TelemetryChannel;
  readonly isPackaged: boolean;
  readonly dev: boolean;
}): TelemetryBuildContext => ({
  channel: options.channel ?? (/-nightly\.\d+$/.test(options.version) ? "nightly" : "stable"),
  isDevelopment: options.dev || !options.isPackaged || /-dev(?:\.|$)/.test(options.version),
});

export const resolveDesktopTelemetryConsent = (
  settings: ProductTelemetrySettings | null | undefined,
  env: TelemetryEnv,
  build: TelemetryBuildContext
): ResolvedConsent => resolveConsent(settings, env, build);

export interface DesktopDiagnosticsOptions {
  /** Base Electron `userData` directory (stores files under `<userData>/telemetry/`). */
  readonly userDataDir: string;
  readonly appVersion: string;
  readonly channel: TelemetryChannel;
  readonly performanceClass?: PerformanceClass;
  readonly now?: () => number;
  /** Main's network fetcher (`internetFetch` from `src/main/net.ts` in production). */
  readonly request: InternetFetch;
  readonly crashUrl?: string;
  readonly profileUrl?: string;
  readonly registrationUrl?: string;
  readonly identity?: DesktopIdentityProvider;
  readonly budgets?: DesktopProfileBudgets;
  readonly captureProfile?: DesktopProfileCaptureFn;
  readonly captureDurationMs?: number;
  readonly profileTtlSeconds?: number;
}

export interface DesktopDiagnostics {
  readonly crashSink: CrashSink;
  readonly recordMainError: (
    kind: "uncaughtException" | "unhandledRejection",
    error: DesktopRejectionValue
  ) => boolean;
  readonly flushCrashes: () => Promise<number>;
  readonly reportBudgetBreach: (sample: DesktopBudgetSample) => Promise<DesktopProfileResult>;
  readonly takeUploadedProfileId: (hour?: UtcHour) => ProfileId | null;
  readonly pendingCrashCount: () => number;
  readonly updateConsent: (next: ResolvedConsent) => void;
  readonly reset: () => void;
  readonly dispose: () => void;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const buildCrashOptions = (
  options: DesktopDiagnosticsOptions,
  telemetryDir: string,
  now: () => number,
  identity: DesktopIdentityProvider
): DesktopCrashDiagnosticsOptions => {
  const out: Mutable<DesktopCrashDiagnosticsOptions> = {
    telemetryDir,
    appVersion: options.appVersion,
    channel: options.channel,
    now,
    request: options.request,
    identity,
  };

  if (options.performanceClass !== undefined) out.performanceClass = options.performanceClass;

  if (options.crashUrl !== undefined) out.crashUrl = options.crashUrl;

  if (options.registrationUrl !== undefined) out.registrationUrl = options.registrationUrl;

  return out;
};

const buildProfileOptions = (
  options: DesktopDiagnosticsOptions,
  telemetryDir: string,
  now: () => number,
  identity: DesktopIdentityProvider
): DesktopProfileDiagnosticsOptions => {
  const out: Mutable<DesktopProfileDiagnosticsOptions> = {
    telemetryDir,
    now,
    request: options.request,
    identity,
  };

  if (options.profileUrl !== undefined) out.profileUrl = options.profileUrl;

  if (options.registrationUrl !== undefined) out.registrationUrl = options.registrationUrl;

  if (options.budgets !== undefined) out.budgets = options.budgets;

  if (options.captureProfile !== undefined) out.captureProfile = options.captureProfile;

  if (options.captureDurationMs !== undefined) out.captureDurationMs = options.captureDurationMs;

  if (options.profileTtlSeconds !== undefined) out.ttlSeconds = options.profileTtlSeconds;

  return out;
};

export const createDesktopDiagnostics = (
  options: DesktopDiagnosticsOptions,
  initialConsent: ResolvedConsent
): DesktopDiagnostics => {
  const telemetryDir = join(options.userDataDir, "telemetry");
  const now = options.now ?? Date.now;
  const identity = options.identity ?? desktopIdentityFiles(telemetryDir, now);

  const crashes = createDesktopCrashDiagnostics(
    buildCrashOptions(options, telemetryDir, now, identity),
    initialConsent
  );

  const profiles = createDesktopProfileDiagnostics(
    buildProfileOptions(options, telemetryDir, now, identity),
    initialConsent
  );

  return {
    crashSink: crashes.sink,
    recordMainError: crashes.recordMainError,
    flushCrashes: crashes.flush,
    reportBudgetBreach: profiles.reportBudgetBreach,
    takeUploadedProfileId: profiles.takeUploadedProfileId,
    pendingCrashCount: crashes.pendingCount,
    updateConsent: (next) => {
      crashes.updateConsent(next);
      profiles.updateConsent(next);
    },
    reset: () => {
      crashes.clear();
      profiles.reset();
    },
    dispose: () => {
      crashes.stop();
      profiles.stop();
    },
  };
};

export interface DesktopProcessErrorTarget {
  on(event: "uncaughtException", listener: (error: Error) => void): this;
  on(event: "unhandledRejection", listener: (reason: DesktopRejectionValue) => void): this;
  off(event: "uncaughtException", listener: (error: Error) => void): this;
  off(event: "unhandledRejection", listener: (reason: DesktopRejectionValue) => void): this;
}

/** Attaches Desktop main-process crash hooks; returns a cleanup function. */
export const installDesktopCrashHooks = (
  diagnostics: Pick<DesktopDiagnostics, "recordMainError">,
  target: DesktopProcessErrorTarget = process
): (() => void) => {
  const onUncaught = (error: Error) => {
    try {
      diagnostics.recordMainError("uncaughtException", error);
    } catch {
      // Never throw from a crash hook.
    }
  };

  const onRejection = (reason: DesktopRejectionValue) => {
    try {
      diagnostics.recordMainError("unhandledRejection", reason);
    } catch {
      // Never throw from a crash hook.
    }
  };

  target.on("uncaughtException", onUncaught);
  target.on("unhandledRejection", onRejection);

  return () => {
    target.off("uncaughtException", onUncaught);
    target.off("unhandledRejection", onRejection);
  };
};
