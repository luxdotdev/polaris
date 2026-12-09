/**
 * Lazy Electron main-process wiring for Product Telemetry Diagnostics (ADR 0142, ENG-1386).
 * Imports neither `@noble/*` crypto nor `node:inspector` at startup or while diagnostics are off.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ProductTelemetrySettings } from "@polaris/protocol";
import {
  resolveConsent,
  type ResolvedConsent,
  type TelemetryChannel,
  type TelemetryEnv,
} from "@polaris/telemetry/consent";
import type { ProfileId, UtcHour } from "@polaris/telemetry/report";
import type { Tracer } from "effect";
import {
  crashRecorder,
  crashSpans,
  createCrashLog,
  type CrashEntry,
  type CrashSink,
} from "../../crashes/index.ts";
import type { InternetFetch } from "../../net.ts";
import type { Settings } from "../../settings.ts";
import type {
  DesktopBudgetSample,
  DesktopDiagnostics,
  DesktopDiagnosticsOptions,
  DesktopIdentityProvider,
  DesktopProcessErrorTarget,
  DesktopProfileBudgets,
  DesktopProfileCaptureFn,
  DesktopProfileResult,
  DesktopRejectionValue,
  StartedDesktopDiagnostics,
} from "./index.ts";

const DESKTOP_FLUSH_INTERVAL_MS = 60 * 60 * 1_000;

export interface ElectronDiagnosticsApp {
  readonly isPackaged: boolean;
  getVersion(): string;
  getPath(name: "logs"): string;
  once(event: "will-quit", listener: () => void): this;
}

export interface StartDesktopDiagnosticsInput {
  readonly app: ElectronDiagnosticsApp;
  readonly userData: string;
  readonly dev: boolean;
  readonly settings: Settings;
  readonly env?: TelemetryEnv;
  readonly tracer: Tracer.Tracer;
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

export interface DesktopDiagnosticsWiring {
  readonly recordCrash: CrashSink;
  readonly diagnostics: StartedDesktopDiagnostics;
  readonly syncSettings: (next: Settings) => void;
  readonly dispose: () => void;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const resolveDesktopBuild = (
  version: string,
  channel: TelemetryChannel | undefined,
  isPackaged: boolean,
  dev: boolean
) => ({
  channel: channel ?? (/-nightly\.20\d{2}[01]\d[0-3]\d$/.test(version) ? "nightly" : "stable"),
  isDevelopment: dev || !isPackaged || /-dev(?:\.|$)/.test(version),
});

const toRuntimeOptions = (
  input: StartDesktopDiagnosticsInput,
  channel: TelemetryChannel
): DesktopDiagnosticsOptions => {
  const out: Mutable<DesktopDiagnosticsOptions> = {
    userDataDir: input.userData,
    appVersion: input.app.getVersion(),
    channel,
    request: input.request,
  };

  if (input.now !== undefined) out.now = input.now;

  if (input.crashUrl !== undefined) out.crashUrl = input.crashUrl;

  if (input.profileUrl !== undefined) out.profileUrl = input.profileUrl;

  if (input.registrationUrl !== undefined) out.registrationUrl = input.registrationUrl;

  if (input.identity !== undefined) out.identity = input.identity;

  if (input.budgets !== undefined) out.budgets = input.budgets;

  if (input.captureProfile !== undefined) out.captureProfile = input.captureProfile;

  return out;
};

const createLazyDesktopDiagnostics = (
  input: StartDesktopDiagnosticsInput,
  env: TelemetryEnv
): StartedDesktopDiagnostics => {
  const telemetryDir = join(input.userData, "telemetry");
  const crashesPath = join(telemetryDir, "crashes.json");
  const version = input.app.getVersion();

  const resolveFor = (
    settings: ProductTelemetrySettings | null | undefined,
    channel: TelemetryChannel | undefined
  ) => {
    const build = resolveDesktopBuild(version, channel, input.app.isPackaged, input.dev);

    return { build, consent: resolveConsent(settings, env, build) };
  };

  let state = resolveFor(input.settings.productTelemetry, input.settings.appUpdateChannel);
  let runtime: DesktopDiagnostics | undefined;
  let loading: Promise<DesktopDiagnostics> | undefined;
  let closed = false;
  let pendingWork: Promise<void> = Promise.resolve();

  const purgeDisabledFiles = () => {
    if (!state.consent.tiers.crashReports && runtime === undefined) {
      rmSync(crashesPath, { force: true });
    }
  };

  purgeDisabledFiles();

  const load = async (): Promise<DesktopDiagnostics> => {
    if (runtime !== undefined) return runtime;

    loading ??= import("./index.ts").then(({ createDesktopDiagnostics }) => {
      if (closed) throw new Error("Desktop Diagnostics has stopped");
      runtime ??= createDesktopDiagnostics(
        toRuntimeOptions(input, state.build.channel),
        state.consent
      );

      return runtime;
    });

    return loading;
  };

  const enqueueCrashWork = (run: (diag: DesktopDiagnostics) => void): boolean => {
    if (!state.consent.tiers.crashReports || closed) return false;

    if (runtime !== undefined) {
      run(runtime);

      return true;
    }

    pendingWork = pendingWork.then(async () => {
      if (!state.consent.tiers.crashReports || closed) return;
      const diag = await load();

      if (!state.consent.tiers.crashReports || closed) return;
      run(diag);
    });

    return true;
  };

  const crashSink: CrashSink = (entry: CrashEntry) => {
    enqueueCrashWork((diag) => diag.crashSink(entry));
  };

  const recordMainError = (
    kind: "uncaughtException" | "unhandledRejection",
    error: DesktopRejectionValue
  ): boolean =>
    enqueueCrashWork((diag) => {
      diag.recordMainError(kind, error);
    });

  const flushCrashes = async (): Promise<number> => {
    await pendingWork;
    purgeDisabledFiles();

    if (!state.consent.tiers.crashReports || !state.consent.send || closed) return 0;

    if (runtime === undefined && !existsSync(crashesPath)) return 0;

    return (await load()).flushCrashes();
  };

  const reportBudgetBreach = async (sample: DesktopBudgetSample): Promise<DesktopProfileResult> => {
    if (!state.consent.tiers.cpuProfiles) return { status: "skipped", reason: "tier-off" };

    if (!state.consent.send) return { status: "skipped", reason: "not-sending" };

    if (closed) return { status: "skipped", reason: "aborted" };

    return (await load()).reportBudgetBreach(sample);
  };

  const target: DesktopProcessErrorTarget = input.processTarget ?? process;

  const onUncaught = (error: Error) => {
    if (!state.consent.tiers.crashReports) return;

    try {
      recordMainError("uncaughtException", error);
    } catch {
      // Never throw from a crash hook.
    }
  };

  const onRejection = (reason: DesktopRejectionValue) => {
    if (!state.consent.tiers.crashReports) return;

    try {
      recordMainError("unhandledRejection", reason);
    } catch {
      // Never throw from a crash hook.
    }
  };

  let hooksAttached = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  if (!state.consent.lockedOff) {
    target.on("uncaughtException", onUncaught);
    target.on("unhandledRejection", onRejection);
    hooksAttached = true;

    if (state.consent.send && existsSync(crashesPath)) void flushCrashes();

    timer = setInterval(() => {
      void flushCrashes();
    }, DESKTOP_FLUSH_INTERVAL_MS);
    timer.unref();
  }

  const updateConsent = (next: ResolvedConsent) => {
    state = { ...state, consent: next };
    runtime?.updateConsent(next);
    purgeDisabledFiles();
  };

  return {
    crashSink,
    recordMainError,
    flushCrashes,
    reportBudgetBreach,
    takeUploadedProfileId: (hour?: UtcHour): ProfileId | null =>
      state.consent.tiers.cpuProfiles && runtime !== undefined
        ? runtime.takeUploadedProfileId(hour)
        : null,
    pendingCrashCount: () =>
      state.consent.tiers.crashReports && runtime !== undefined ? runtime.pendingCrashCount() : 0,
    updateConsent,
    syncSettings: (nextSettings, nextChannel) => {
      state = resolveFor(nextSettings, nextChannel);
      runtime?.updateConsent(state.consent);
      purgeDisabledFiles();
    },
    reset: () => {
      if (runtime !== undefined) {
        runtime.reset();

        return;
      }

      rmSync(crashesPath, { force: true });
      rmSync(join(telemetryDir, "profile-day"), { force: true });
    },
    dispose: () => {
      closed = true;

      if (hooksAttached) {
        target.off("uncaughtException", onUncaught);
        target.off("unhandledRejection", onRejection);
        hooksAttached = false;
      }

      if (timer !== undefined) clearInterval(timer);
      runtime?.dispose();
    },
  };
};

/** Starts Desktop main-process crash & CPU Profile diagnostics lazily and composes `crashRecorder`. */
export const startDesktopDiagnostics = (
  input: StartDesktopDiagnosticsInput
): DesktopDiagnosticsWiring => {
  const env: TelemetryEnv = input.env ?? {
    CI: process.env.CI,
    DO_NOT_TRACK: process.env.DO_NOT_TRACK,
    POLARIS_TELEMETRY: process.env.POLARIS_TELEMETRY,
  };

  const diagnostics = createLazyDesktopDiagnostics(input, env);

  const recordCrash = crashRecorder(
    createCrashLog({ dir: input.app.getPath("logs"), version: input.app.getVersion() }).write,
    crashSpans(input.tracer),
    diagnostics.crashSink
  );

  input.app.once("will-quit", () => diagnostics.dispose());

  return {
    recordCrash,
    diagnostics,
    syncSettings: (next) => diagnostics.syncSettings(next.productTelemetry, next.appUpdateChannel),
    dispose: diagnostics.dispose,
  };
};

/** Compact positional entry for `apps/desktop/src/main/index.ts`. */
export const wireDiagnostics = (
  app: ElectronDiagnosticsApp,
  userData: string,
  dev: boolean,
  settings: Settings,
  tracer: Tracer.Tracer,
  request: InternetFetch
): DesktopDiagnosticsWiring =>
  startDesktopDiagnostics({ app, userData, dev, settings, tracer, request });
