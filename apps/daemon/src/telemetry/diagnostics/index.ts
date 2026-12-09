/**
 * Daemon Product Telemetry Diagnostics: scrubbed crash reports and opt-in CPU Profiles
 * (ADR 0142, ENG-1386).
 */
import { join } from "node:path";
import type {
  ErrorTag,
  PerformanceClass,
  ProfileId,
  ResolvedConsent,
  TelemetryBuildContext,
  TelemetryEnv,
  UtcHour,
} from "@polaris/telemetry";
import { Clock, Context, Effect, Layer, Option, Schedule, Schema } from "effect";
import { polarisHome } from "../../paths.ts";
import { VERSION } from "../../service/platform.ts";
import { hostSettingsPath } from "../../settings/index.ts";
import { daemonTelemetryBuild, hostTelemetryConsent } from "../consent/index.ts";
import { identityFiles } from "../send/identity.ts";
import { firstTelemetryDelay } from "../send/index.ts";
import {
  createCrashSender,
  type CrashIdentityProvider,
  type CrashSenderOptions,
} from "./crashSender.ts";
import {
  DEFAULT_PROFILE_BUDGETS,
  isBudgetExceeded,
  profileDayStore,
  type BudgetSample,
  type ProfileBudgets,
} from "./profileBudget.ts";
import { captureInspectorCpuProfile, type ProfileCaptureFn } from "./profileCapture.ts";
import { scrubCpuProfile } from "./profileScrub.ts";
import { uploadScrubbedCpuProfile, type ProfileUploadOptions } from "./profileUpload.ts";
import {
  buildCrashReport,
  classifyCrashTag,
  type BuildCrashReportInput,
  type CrashKind,
} from "./scrub.ts";

export {
  buildCrashReport,
  classifyCrashTag,
  cleanRelativeFile,
  currentPerformanceClass,
  EXTERNAL_CRASH_FRAME,
  mapLocationToPackage,
  MAX_CRASH_FRAMES,
  sanitizeFunctionName,
  scrubStack,
  type BuildCrashReportInput,
  type CrashKind,
  type MappedLocation,
  type ScrubStackOptions,
} from "./scrub.ts";

export {
  RawCpuProfile,
  ScrubbedCallFrame,
  ScrubbedCpuNode,
  ScrubbedCpuProfile,
  scrubCpuProfile,
  type ScrubProfileOptions,
} from "./profileScrub.ts";

export { crashQueue, type CrashQueue } from "./crashQueue.ts";

export {
  createCrashSender,
  type CrashIdentityProvider,
  type CrashSender,
  type CrashSenderOptions,
} from "./crashSender.ts";

export {
  DEFAULT_PROFILE_BUDGETS,
  isBudgetExceeded,
  profileDayStore,
  utcDayOf,
  type BudgetMetric,
  type BudgetSample,
  type ProfileBudgets,
  type ProfileDayStore,
} from "./profileBudget.ts";

export { captureInspectorCpuProfile, type ProfileCaptureFn } from "./profileCapture.ts";

export {
  uploadScrubbedCpuProfile,
  type ProfileUploadOptions,
  type ProfileUploadOutcome,
} from "./profileUpload.ts";

export interface DaemonDiagnosticsOptions {
  /** Directory holding `identity.json`, `registered`, `crashes.json`, and `profile-day`. */
  readonly telemetryDir: string;
  readonly version: string;
  readonly channel: TelemetryBuildContext["channel"];
  readonly performanceClass?: PerformanceClass;
  readonly now: () => number;
  readonly request?: typeof fetch;
  readonly crashUrl?: string;
  readonly profileUrl?: string;
  readonly registrationUrl?: string;
  readonly identity?: CrashIdentityProvider;
  readonly budgets?: ProfileBudgets;
  readonly captureProfile?: ProfileCaptureFn;
  readonly captureDurationMs?: number;
  readonly profileTtlSeconds?: number;
}

export type ProfileBreachResult =
  | { readonly status: "uploaded"; readonly profileId: ProfileId }
  | {
      readonly status: "skipped";
      readonly reason:
        | "tier-off"
        | "not-sending"
        | "within-budget"
        | "daily-cap"
        | "in-flight"
        | "capture-empty"
        | "scrub-failed"
        | "too-large"
        | "aborted"
        | "upload-failed";
    };

export interface DaemonDiagnosticsController {
  /** Scrubs and enqueues a Daemon JS crash report under the `crashReports` tier. */
  readonly recordCrash: (kind: CrashKind, stack?: string | null, tag?: ErrorTag) => boolean;
  /** Enqueues a native crash signal (tag only, no stack frames, no minidumps). */
  readonly recordNativeSignal: () => boolean;
  /** Flushes queued crash reports through the shared Installation ID and ingest route. */
  readonly flushCrashes: () => Promise<number>;
  /** Captures, scrubs, compresses and uploads a CPU Profile if over budget, tier on, and < 1/day. */
  readonly reportBudgetBreach: (sample: BudgetSample) => Promise<ProfileBreachResult>;
  /** Consumes an uploaded Profile ID so the next hourly Telemetry Report can attach `cpuProfileId`. */
  readonly takeUploadedProfileId: (hour?: UtcHour) => ProfileId | null;
  readonly pendingCrashCount: () => number;
  readonly updateConsent: (next: ResolvedConsent) => void;
  readonly reset: () => void;
  readonly stop: () => void;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const buildCrashSenderOptions = (
  options: DaemonDiagnosticsOptions,
  identity: CrashIdentityProvider
): CrashSenderOptions => {
  const out: Mutable<CrashSenderOptions> = {
    queuePath: join(options.telemetryDir, "crashes.json"),
    now: options.now,
    identity,
  };

  if (options.request !== undefined) out.request = options.request;

  if (options.crashUrl !== undefined) out.crashUrl = options.crashUrl;

  if (options.registrationUrl !== undefined) out.registrationUrl = options.registrationUrl;

  return out;
};

const buildUploadOptions = (
  options: DaemonDiagnosticsOptions,
  identity: CrashIdentityProvider
): ProfileUploadOptions => {
  const out: Mutable<ProfileUploadOptions> = { identity, now: options.now };

  if (options.request !== undefined) out.request = options.request;

  if (options.profileUrl !== undefined) out.profileUrl = options.profileUrl;

  if (options.registrationUrl !== undefined) out.registrationUrl = options.registrationUrl;

  if (options.profileTtlSeconds !== undefined) out.ttlSeconds = options.profileTtlSeconds;

  return out;
};

export const createDaemonDiagnostics = (
  options: DaemonDiagnosticsOptions,
  initialConsent: ResolvedConsent
): DaemonDiagnosticsController => {
  const { telemetryDir, now } = options;
  const identity = options.identity ?? identityFiles(telemetryDir, now);
  const crashes = createCrashSender(buildCrashSenderOptions(options, identity), initialConsent);
  const uploadOptions = buildUploadOptions(options, identity);
  const days = profileDayStore(join(telemetryDir, "profile-day"));
  const budgets = options.budgets ?? DEFAULT_PROFILE_BUDGETS;
  const capture = options.captureProfile ?? captureInspectorCpuProfile;
  const captureDurationMs = options.captureDurationMs ?? 5_000;

  let consent = initialConsent;
  let profileController: AbortController | undefined;

  const updateConsent = (next: ResolvedConsent) => {
    const profileDisabled = !next.tiers.cpuProfiles || !next.send;

    if (profileDisabled) {
      profileController?.abort();

      if (!next.tiers.cpuProfiles) days.clearPending();
    }

    consent = next;
    crashes.updateConsent(next);
  };

  const recordCrash = (kind: CrashKind, stack?: string | null, tag?: ErrorTag): boolean => {
    if (!consent.tiers.crashReports) return false;

    const input: Mutable<BuildCrashReportInput> = {
      tag: tag ?? classifyCrashTag(kind),
      stack: kind === "native-signal" ? null : (stack ?? null),
      processKind: "daemon",
      appVersion: options.version,
      channel: options.channel,
      nowMs: now(),
    };

    if (options.performanceClass !== undefined) input.performanceClass = options.performanceClass;

    const report = buildCrashReport(input);

    return report === null ? false : crashes.record(report);
  };

  const reportBudgetBreach = async (sample: BudgetSample): Promise<ProfileBreachResult> => {
    if (!consent.tiers.cpuProfiles) return { status: "skipped", reason: "tier-off" };

    if (!consent.send) return { status: "skipped", reason: "not-sending" };

    if (!isBudgetExceeded(sample, budgets)) return { status: "skipped", reason: "within-budget" };

    if (profileController !== undefined) return { status: "skipped", reason: "in-flight" };

    const startedAt = now();

    if (!days.canCaptureToday(startedAt)) return { status: "skipped", reason: "daily-cap" };

    // Reserve today's UTC slot before profiling so repeated breaches never capture twice in one day.
    days.markCaptured(startedAt);
    profileController = new AbortController();
    const { signal } = profileController;

    try {
      const raw = await capture(captureDurationMs, signal);

      if (signal.aborted || !consent.tiers.cpuProfiles || !consent.send) {
        return { status: "skipped", reason: "aborted" };
      }

      if (raw === null) return { status: "skipped", reason: "capture-empty" };
      const scrubbed = scrubCpuProfile(raw, { defaultBundlePackage: "@polaris/daemon" });

      if (scrubbed === null) return { status: "skipped", reason: "scrub-failed" };

      const uploaded = await uploadScrubbedCpuProfile(
        scrubbed,
        uploadOptions,
        () => consent,
        signal
      );

      switch (uploaded.outcome) {
        case "uploaded":
          days.recordUploaded(uploaded.profileId, now());

          return { status: "uploaded", profileId: uploaded.profileId };
        case "daily-limit":
          return { status: "skipped", reason: "daily-cap" };
        case "too-large":
          return { status: "skipped", reason: "too-large" };
        case "aborted":
          return { status: "skipped", reason: "aborted" };
        case "skipped":
        case "failed":
          return { status: "skipped", reason: "upload-failed" };
      }
    } finally {
      profileController = undefined;
    }
  };

  return {
    recordCrash,
    recordNativeSignal: () => recordCrash("native-signal", null, "crash-native-signal"),
    flushCrashes: crashes.flush,
    reportBudgetBreach,
    takeUploadedProfileId: (hour) => (consent.tiers.cpuProfiles ? days.takePending(hour) : null),
    pendingCrashCount: crashes.pendingCount,
    updateConsent,
    reset: () => {
      profileController?.abort();
      crashes.clear();
      days.reset();
    },
    stop: () => {
      profileController?.abort();
      crashes.stop();
    },
  };
};

export type RejectionValue = Error | Schema.Json | undefined;

export interface ProcessErrorTarget {
  on(event: "uncaughtException", listener: (error: Error) => void): this;
  on(event: "unhandledRejection", listener: (reason: RejectionValue) => void): this;
  off(event: "uncaughtException", listener: (error: Error) => void): this;
  off(event: "unhandledRejection", listener: (reason: RejectionValue) => void): this;
}

const decodeErrorStack = Schema.decodeUnknownOption(Schema.Struct({ stack: Schema.String }));

const stackOf = (value: RejectionValue): string | null =>
  Option.getOrNull(decodeErrorStack(value))?.stack ?? null;

/** Attaches crash-report hooks to a process emitter; returns a cleanup function. */
export const installProcessCrashHooks = (
  diagnostics: Pick<DaemonDiagnosticsController, "recordCrash">,
  target: ProcessErrorTarget = process
): (() => void) => {
  const onUncaught = (error: Error) => {
    try {
      diagnostics.recordCrash("uncaughtException", stackOf(error));
    } catch {
      // Never throw from a crash hook.
    }
  };

  const onRejection = (reason: RejectionValue) => {
    try {
      diagnostics.recordCrash("unhandledRejection", stackOf(reason));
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

export class DaemonDiagnostics extends Context.Service<
  DaemonDiagnostics,
  DaemonDiagnosticsController
>()("polaris/daemon/DaemonDiagnostics") {}

const HOUR_MS = 3_600_000;

const JITTER_LIMIT_MS = 5 * 60_000;

export interface DaemonDiagnosticsLayerOptions extends Omit<
  DaemonDiagnosticsOptions,
  "now" | "channel"
> {
  readonly settingsPath: string;
  readonly env: TelemetryEnv;
  readonly build: TelemetryBuildContext;
  readonly processTarget?: ProcessErrorTarget;
  readonly jitterMs?: number;
}

export const daemonDiagnosticsLayer = (options: DaemonDiagnosticsLayerOptions) =>
  Layer.effect(
    DaemonDiagnostics,
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const now = () => clock.currentTimeMillisUnsafe();
      const settings = hostTelemetryConsent(options.settingsPath, options.env, options.build);

      const controller = createDaemonDiagnostics(
        { ...options, channel: options.build.channel, now },
        settings.current()
      );

      const detachHooks = installProcessCrashHooks(controller, options.processTarget ?? process);
      const unsubscribe = settings.subscribe(controller.updateConsent);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          detachHooks();
          unsubscribe();
          controller.stop();
        })
      );

      if (!settings.current().lockedOff) {
        const flush = Effect.tryPromise({
          try: () => controller.flushCrashes(),
          catch: () => undefined,
        }).pipe(Effect.ignore);

        const jitter = options.jitterMs ?? Math.floor(Math.random() * JITTER_LIMIT_MS);

        yield* Effect.gen(function* () {
          if (controller.pendingCrashCount() > 0) yield* flush;
          yield* Effect.sleep(firstTelemetryDelay(now(), jitter));
          yield* Effect.repeat(flush, Schedule.spaced(HOUR_MS));
        }).pipe(Effect.forkScoped);
      }

      return DaemonDiagnostics.of(controller);
    })
  );

export const DaemonDiagnosticsLive = Layer.unwrap(
  Effect.sync(() =>
    daemonDiagnosticsLayer({
      telemetryDir: join(polarisHome(), "telemetry"),
      settingsPath: hostSettingsPath(),
      env: {
        CI: process.env.CI,
        DO_NOT_TRACK: process.env.DO_NOT_TRACK,
        POLARIS_TELEMETRY: process.env.POLARIS_TELEMETRY,
      },
      build: daemonTelemetryBuild(),
      version: VERSION,
    })
  )
);
