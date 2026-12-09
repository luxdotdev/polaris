/**
 * Electron main-process wiring for Product Telemetry Diagnostics (ADR 0142, ENG-1386).
 * Composes the local crash log, Developer Mode Self-Trace crash spans, and scrubbed telemetry sink.
 */
import type { TelemetryEnv } from "@polaris/telemetry";
import type { Tracer } from "effect";
import { crashRecorder, crashSpans, createCrashLog, type CrashSink } from "../../crashes/index.ts";
import type { InternetFetch } from "../../net.ts";
import type { Settings } from "../../settings.ts";
import {
  startDesktopMainDiagnostics,
  type DesktopIdentityProvider,
  type DesktopProcessErrorTarget,
  type DesktopProfileBudgets,
  type DesktopProfileCaptureFn,
  type StartedDesktopDiagnostics,
  type StartDesktopMainDiagnosticsOptions,
} from "./index.ts";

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

/** Starts Desktop main-process crash & CPU Profile diagnostics and composes `crashRecorder`. */
export const startDesktopDiagnostics = (
  input: StartDesktopDiagnosticsInput
): DesktopDiagnosticsWiring => {
  const env: TelemetryEnv = input.env ?? {
    CI: process.env.CI,
    DO_NOT_TRACK: process.env.DO_NOT_TRACK,
    POLARIS_TELEMETRY: process.env.POLARIS_TELEMETRY,
  };

  const options: Mutable<StartDesktopMainDiagnosticsOptions> = {
    userDataDir: input.userData,
    appVersion: input.app.getVersion(),
    isPackaged: input.app.isPackaged,
    dev: input.dev,
    settings: input.settings.productTelemetry,
    env,
    request: input.request,
  };

  if (input.settings.appUpdateChannel !== undefined) {
    options.channel = input.settings.appUpdateChannel;
  }

  if (input.now !== undefined) options.now = input.now;

  if (input.crashUrl !== undefined) options.crashUrl = input.crashUrl;

  if (input.profileUrl !== undefined) options.profileUrl = input.profileUrl;

  if (input.registrationUrl !== undefined) options.registrationUrl = input.registrationUrl;

  if (input.identity !== undefined) options.identity = input.identity;

  if (input.budgets !== undefined) options.budgets = input.budgets;

  if (input.captureProfile !== undefined) options.captureProfile = input.captureProfile;

  if (input.processTarget !== undefined) options.processTarget = input.processTarget;

  const diagnostics = startDesktopMainDiagnostics(options);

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
