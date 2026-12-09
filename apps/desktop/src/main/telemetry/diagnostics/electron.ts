import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ProductTelemetrySettings } from "@polaris/protocol";
import {
  resolveConsent,
  telemetryTiersReduced,
  type ResolvedConsent,
  type TelemetryChannel,
  type TelemetryEnv,
} from "@polaris/telemetry/consent";
import type { ProfileId, UtcHour } from "@polaris/telemetry/report";
import type { Tracer } from "effect";
import { crashRecorder, crashSpans, createCrashLog, type CrashSink } from "../../crashes/index.ts";
import type { Settings } from "../../settings.ts";
import { clientTelemetryBuild } from "../consent.ts";
import { removeObsoleteDesktopIdentity } from "../identity.ts";
import { isDesktopBudgetExceeded, type DesktopBudgetSample } from "./budget.ts";
import { installDesktopCrashHooks, type DesktopProcessErrorTarget } from "./fatal.ts";
import type { DesktopCrashDiagnostics } from "./crash.ts";
import type { DesktopDiagnosticsOptions } from "./index.ts";
import type { DesktopProfileDiagnostics, DesktopProfileResult } from "./profile.ts";

export interface ElectronDiagnosticsApp {
  readonly isPackaged: boolean;
  getVersion(): string;
  getPath(name: "logs"): string;
  once(event: "will-quit", listener: () => void): this;
}

export interface StartDesktopDiagnosticsInput extends Omit<
  DesktopDiagnosticsOptions,
  "userDataDir" | "appVersion" | "channel"
> {
  readonly app: ElectronDiagnosticsApp;
  readonly userData: string;
  readonly dev: boolean;
  readonly settings: Settings;
  readonly env?: TelemetryEnv;
  readonly tracer: Tracer.Tracer;
  readonly processTarget?: DesktopProcessErrorTarget;
}

const warn = (error: Error) => console.warn("polaris: Desktop telemetry diagnostics failed", error);

const createLazyDesktopDiagnostics = (input: StartDesktopDiagnosticsInput, env: TelemetryEnv) => {
  const telemetryDir = join(input.userData, "telemetry");
  const crashesPath = join(telemetryDir, "crashes.json");
  const profilePath = join(telemetryDir, "profile-day");
  const version = input.app.getVersion();
  const target = input.processTarget ?? process;

  const resolveFor = (
    settings: ProductTelemetrySettings | undefined,
    channel?: TelemetryChannel
  ) => {
    const built = clientTelemetryBuild(version, input.app.isPackaged && !input.dev);
    const build = { ...built, channel: channel ?? built.channel };

    return { channel: build.channel, consent: resolveConsent(settings, env, build) };
  };

  let state = resolveFor(input.settings.productTelemetry, input.settings.appUpdateChannel);
  let crashes: DesktopCrashDiagnostics | undefined;
  let profiles: DesktopProfileDiagnostics | undefined;
  let loadingCrashes: Promise<DesktopCrashDiagnostics | undefined> | undefined;
  let loadingProfiles: Promise<DesktopProfileDiagnostics | undefined> | undefined;
  let closed = false;
  let generation = 0;
  let detachMonitor: (() => void) | undefined;
  let pendingCrashes: Promise<void> | undefined;

  const valid = (at: number) => !closed && at === generation;
  const canSendCrashes = () => !closed && state.consent.send && state.consent.tiers.crashReports;
  const canSendProfiles = () => !closed && state.consent.send && state.consent.tiers.cpuProfiles;

  const invalidate = () => {
    generation += 1;
    loadingCrashes = undefined;
    loadingProfiles = undefined;
    pendingCrashes = undefined;
  };

  const runtimeOptions = { ...input, telemetryDir, now: input.now ?? Date.now };

  const loadCrashes = () => {
    if (crashes !== undefined) return Promise.resolve(crashes);
    const at = generation;
    loadingCrashes ??= import("./crash.ts").then(({ createDesktopCrashDiagnostics }) => {
      if (!valid(at)) return undefined;
      crashes = createDesktopCrashDiagnostics(
        { ...runtimeOptions, appVersion: version, channel: state.channel },
        state.consent
      );

      return crashes;
    });

    return loadingCrashes;
  };

  const loadProfiles = () => {
    if (profiles !== undefined) return Promise.resolve(profiles);
    const at = generation;
    loadingProfiles ??= import("./profile.ts").then(({ createDesktopProfileDiagnostics }) => {
      if (!valid(at)) return undefined;

      const expiry =
        input.profileTtlSeconds === undefined ? {} : { ttlSeconds: input.profileTtlSeconds };

      profiles = createDesktopProfileDiagnostics({ ...runtimeOptions, ...expiry }, state.consent);

      return profiles;
    });

    return loadingProfiles;
  };

  const syncMonitor = () => {
    if (!canSendCrashes()) {
      detachMonitor?.();
      detachMonitor = undefined;

      return;
    }

    if (detachMonitor !== undefined) return;
    const at = generation;

    // Preload before attaching: a fatal event must finish its scrubbed write synchronously.
    return loadCrashes()
      .then((diag) => {
        if (!valid(at) || diag === undefined || detachMonitor !== undefined) return;
        detachMonitor = installDesktopCrashHooks(diag, target);
      })
      .catch(warn);
  };

  const purgeDisabledFiles = (consent: ResolvedConsent) => {
    if (!consent.tiers.crashReports) rmSync(crashesPath, { force: true });

    if (!consent.tiers.cpuProfiles) rmSync(profilePath, { force: true });
  };

  const crashSink: CrashSink = (entry) => {
    if (closed || !state.consent.tiers.crashReports) return;

    if (crashes !== undefined) {
      crashes.sink(entry);

      return;
    }

    const at = generation;
    pendingCrashes = Promise.all([pendingCrashes, loadCrashes()])
      .then(([, diag]) => {
        if (valid(at)) diag?.sink(entry);
      })
      .catch(warn);
  };

  const flushCrashes = async () => {
    if (!canSendCrashes()) return 0;
    const at = generation;
    await pendingCrashes;

    if (!valid(at) || (loadingCrashes === undefined && !existsSync(crashesPath))) return 0;
    const diag = await loadCrashes();

    return valid(at) ? (diag?.flush() ?? 0) : 0;
  };

  purgeDisabledFiles(state.consent);
  const ready = syncMonitor();

  if (canSendCrashes() && existsSync(crashesPath)) void flushCrashes().catch(warn);

  return {
    crashSink,
    flushCrashes,
    ready,
    reportBudgetBreach: async (sample: DesktopBudgetSample): Promise<DesktopProfileResult> => {
      if (closed) return { status: "skipped", reason: "aborted" };

      if (!state.consent.tiers.cpuProfiles) return { status: "skipped", reason: "tier-off" };

      if (!state.consent.send) return { status: "skipped", reason: "not-sending" };

      if (!isDesktopBudgetExceeded(sample, input.budgets)) {
        return { status: "skipped", reason: "within-budget" };
      }

      const at = generation;
      const diag = await loadProfiles();

      return !valid(at) || diag === undefined
        ? { status: "skipped", reason: "aborted" }
        : diag.reportBudgetBreach(sample);
    },
    peekProfileForReport: async (hour: UtcHour): Promise<ProfileId | null> => {
      if (!canSendProfiles() || (profiles === undefined && !existsSync(profilePath))) return null;
      const at = generation;
      const diag = await loadProfiles();

      return valid(at) ? (diag?.peekProfileForReport(hour) ?? null) : null;
    },
    profileQueued: (id: ProfileId) => profiles?.profileQueued(id),
    pendingCrashCount: () => crashes?.pendingCount() ?? 0,
    syncSettings: (settings: Settings) => {
      const next = resolveFor(settings.productTelemetry, settings.appUpdateChannel);
      const previous = state;
      state = next;
      const { consent } = next;
      crashes?.updateConsent(consent);
      profiles?.updateConsent(consent);

      if (previous.channel !== next.channel) {
        detachMonitor?.();
        detachMonitor = undefined;
        crashes?.stop();
        crashes = undefined;
      }

      if (
        previous.channel !== next.channel ||
        previous.consent.send !== consent.send ||
        telemetryTiersReduced(previous.consent, consent) ||
        telemetryTiersReduced(consent, previous.consent)
      )
        invalidate();

      if (crashes === undefined && !consent.tiers.crashReports)
        rmSync(crashesPath, { force: true });

      if (profiles === undefined && !consent.tiers.cpuProfiles)
        rmSync(profilePath, { force: true });
      void syncMonitor();
    },
    reset: () => {
      invalidate();
      crashes?.clear();
      profiles?.reset();
      rmSync(crashesPath, { force: true });
      rmSync(profilePath, { force: true });
      removeObsoleteDesktopIdentity(telemetryDir);
      void syncMonitor();
    },
    dispose: () => {
      closed = true;
      invalidate();
      void syncMonitor();
      crashes?.stop();
      profiles?.stop();
    },
  };
};

/** Composes local crash recording with consent-gated Desktop telemetry diagnostics. */
export const startDesktopDiagnostics = (input: StartDesktopDiagnosticsInput) => {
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

  input.app.once("will-quit", diagnostics.dispose);

  return {
    recordCrash,
    diagnostics,
    ready: diagnostics.ready,
    syncSettings: diagnostics.syncSettings,
  };
};
