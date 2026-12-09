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
  channel:
    options.channel ??
    (/-nightly\.20\d{2}[01]\d[0-3]\d$/.test(options.version) ? "nightly" : "stable"),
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

const DESKTOP_FLUSH_INTERVAL_MS = 60 * 60 * 1_000;

export interface StartDesktopMainDiagnosticsOptions {
  readonly userDataDir: string;
  readonly appVersion: string;
  readonly channel?: TelemetryChannel;
  readonly isPackaged: boolean;
  readonly dev: boolean;
  readonly settings: ProductTelemetrySettings | null | undefined;
  readonly env: TelemetryEnv;
  readonly request: InternetFetch;
  readonly now?: () => number;
  readonly crashUrl?: string;
  readonly profileUrl?: string;
  readonly registrationUrl?: string;
  readonly identity?: DesktopIdentityProvider;
  readonly budgets?: DesktopProfileBudgets;
  readonly captureProfile?: DesktopProfileCaptureFn;
  readonly processTarget?: DesktopProcessErrorTarget;
}

export interface StartedDesktopDiagnostics extends DesktopDiagnostics {
  /** Recomputes effective consent after `settings.json` updates. */
  readonly syncSettings: (
    nextSettings: ProductTelemetrySettings | null | undefined,
    nextChannel?: TelemetryChannel
  ) => void;
}

/** Starts Desktop main-process crash & CPU Profile diagnostics with process hooks and hourly flush. */
export const startDesktopMainDiagnostics = (
  options: StartDesktopMainDiagnosticsOptions
): StartedDesktopDiagnostics => {
  const resolveFor = (
    settings: ProductTelemetrySettings | null | undefined,
    channel: TelemetryChannel | undefined
  ) => {
    const buildInput: Mutable<{
      version: string;
      channel?: TelemetryChannel;
      isPackaged: boolean;
      dev: boolean;
    }> = {
      version: options.appVersion,
      isPackaged: options.isPackaged,
      dev: options.dev,
    };

    if (channel !== undefined) buildInput.channel = channel;

    const build = desktopTelemetryBuild(buildInput);

    return { build, consent: resolveDesktopTelemetryConsent(settings, options.env, build) };
  };

  const initial = resolveFor(options.settings, options.channel);

  const diagOptions: Mutable<DesktopDiagnosticsOptions> = {
    userDataDir: options.userDataDir,
    appVersion: options.appVersion,
    channel: initial.build.channel,
    request: options.request,
  };

  if (options.now !== undefined) diagOptions.now = options.now;

  if (options.crashUrl !== undefined) diagOptions.crashUrl = options.crashUrl;

  if (options.profileUrl !== undefined) diagOptions.profileUrl = options.profileUrl;

  if (options.registrationUrl !== undefined) diagOptions.registrationUrl = options.registrationUrl;

  if (options.identity !== undefined) diagOptions.identity = options.identity;

  if (options.budgets !== undefined) diagOptions.budgets = options.budgets;

  if (options.captureProfile !== undefined) diagOptions.captureProfile = options.captureProfile;

  const diagnostics = createDesktopDiagnostics(diagOptions, initial.consent);
  const detachHooks = installDesktopCrashHooks(diagnostics, options.processTarget ?? process);
  let timer: ReturnType<typeof setInterval> | undefined;

  if (!initial.consent.lockedOff) {
    if (initial.consent.send && diagnostics.pendingCrashCount() > 0) {
      void diagnostics.flushCrashes();
    }

    timer = setInterval(() => {
      void diagnostics.flushCrashes();
    }, DESKTOP_FLUSH_INTERVAL_MS);
    timer.unref();
  }

  return {
    ...diagnostics,
    syncSettings: (nextSettings, nextChannel) => {
      diagnostics.updateConsent(resolveFor(nextSettings, nextChannel).consent);
    },
    dispose: () => {
      detachHooks();

      if (timer !== undefined) clearInterval(timer);
      diagnostics.dispose();
    },
  };
};
