/**
 * Daemon Product Telemetry Diagnostics: scrubbed crash reports and opt-in CPU Profiles
 * (ADR 0142, ENG-1386).
 */
import { join } from "node:path";
import type { CrashQueue } from "./crashQueue.ts";
import { monitorFatalErrors, type ProcessErrorTarget } from "./fatal.ts";
import type {
  CrashStack,
  ErrorTag,
  PerformanceClass,
  ProfileId,
  ResolvedConsent,
  TelemetryBuildContext,
  UtcHour,
} from "@polaris/telemetry";
import { identityFiles, type TelemetryFetch } from "@polaris/telemetry/send";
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
  currentPerformanceClass,
  EXTERNAL_CRASH_FRAME,
  mapLocationToPackage,
  MAX_CRASH_FRAMES,
  scrubStack,
  type BuildCrashReportInput,
  type CrashKind,
  type ScrubStackOptions,
} from "./scrub.ts";

export {
  RawCpuProfile,
  ScrubbedCallFrame,
  ScrubbedCpuNode,
  ScrubbedCpuProfile,
  scrubCpuProfile,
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
  readonly request?: TelemetryFetch;
  readonly crashUrl?: string;
  readonly crashQueue?: CrashQueue;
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
        | "pending-report"
        | "in-flight"
        | "capture-empty"
        | "scrub-failed"
        | "too-large"
        | "aborted"
        | "upload-failed";
    };

export interface DaemonDiagnosticsController {
  /** Scrubs and enqueues a Daemon JS crash report under the `crashReports` tier. */
  readonly recordCrash: (
    kind: CrashKind,
    stack?: CrashStack | string | null,
    tag?: ErrorTag
  ) => boolean;
  /** Enqueues a native crash signal (tag only, no stack frames, no minidumps). */
  readonly recordNativeSignal: () => boolean;
  /** Flushes queued crash reports through the shared Installation ID and ingest route. */
  readonly flushCrashes: () => Promise<number>;
  /** Captures, scrubs, compresses and uploads a CPU Profile if over budget, tier on, and < 1/day. */
  readonly reportBudgetBreach: (sample: BudgetSample) => Promise<ProfileBreachResult>;
  /** Consumes an uploaded Profile ID so the next hourly Telemetry Report can attach `cpuProfileId`. */
  readonly takeUploadedProfileId: (hour?: UtcHour) => ProfileId | null;
  readonly peekUploadedProfileId: () => ProfileId | null;
  readonly profileQueued: (profile: ProfileId) => void;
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

  if (options.crashQueue !== undefined) out.queue = options.crashQueue;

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
  let profilePurgePending = !consent.tiers.cpuProfiles;

  const purgeProfile = () => {
    if (!profilePurgePending) return;
    days.clearPending();
    profilePurgePending = false;
  };

  const updateConsent = (next: ResolvedConsent) => {
    consent = next;

    if (!next.tiers.cpuProfiles || !next.send) profileController?.abort();

    if (!next.tiers.cpuProfiles) profilePurgePending = true;

    try {
      crashes.updateConsent(next);
    } finally {
      purgeProfile();
    }
  };

  const recordCrash = (
    kind: CrashKind,
    stack?: CrashStack | string | null,
    tag?: ErrorTag
  ): boolean => {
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

    purgeProfile();
    const startedAt = now();

    if (!days.canCaptureToday(startedAt)) return { status: "skipped", reason: "daily-cap" };

    if (days.peekPending() !== null) return { status: "skipped", reason: "pending-report" };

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
      const scrubbed = scrubCpuProfile(raw);

      if (scrubbed === null) return { status: "skipped", reason: "scrub-failed" };

      const uploaded = await uploadScrubbedCpuProfile(
        scrubbed,
        uploadOptions,
        () => consent,
        signal
      );

      if (signal.aborted) return { status: "skipped", reason: "aborted" };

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
    takeUploadedProfileId: (hour) => {
      purgeProfile();

      return consent.tiers.cpuProfiles ? days.takePending(hour) : null;
    },
    peekUploadedProfileId: () => {
      purgeProfile();

      return consent.tiers.cpuProfiles ? days.peekPending() : null;
    },
    profileQueued: days.clearPending,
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

export type { ProcessErrorTarget } from "./fatal.ts";

/** Attaches the non-intercepting fatal monitor; returns a cleanup function. */
export const installProcessCrashHooks = (
  diagnostics: Pick<DaemonDiagnosticsController, "recordCrash">,
  target: ProcessErrorTarget = process
): (() => void) => monitorFatalErrors(diagnostics.recordCrash, target);

export {
  DaemonDiagnostics,
  daemonDiagnosticsLayer,
  type DaemonDiagnosticsLayerOptions,
} from "./lazy.ts";
