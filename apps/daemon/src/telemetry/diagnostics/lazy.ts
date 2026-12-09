/**
 * Lazy-loaded Daemon Product Telemetry Diagnostics service and Layer (ADR 0142, ENG-1386).
 * Imports neither `@noble/*` crypto nor `node:inspector` at startup or while diagnostics are off.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ErrorTag, PerformanceClass, ProfileId, UtcHour } from "@polaris/telemetry/report";
import type {
  ResolvedConsent,
  TelemetryBuildContext,
  TelemetryEnv,
} from "@polaris/telemetry/consent";
import { Clock, Context, Effect, Layer, Option, Schedule, Schema } from "effect";
import { polarisHome } from "../../paths.ts";
import { VERSION } from "../../service/platform.ts";
import { hostSettingsPath } from "../../settings/index.ts";
import { daemonTelemetryBuild, hostTelemetryConsent } from "../consent/index.ts";
import { firstTelemetryDelay } from "../send/index.ts";
import type {
  BudgetSample,
  CrashIdentityProvider,
  CrashKind,
  DaemonDiagnosticsController,
  DaemonDiagnosticsOptions,
  ProcessErrorTarget,
  ProfileBreachResult,
  ProfileBudgets,
  ProfileCaptureFn,
  RejectionValue,
} from "./index.ts";

const HOUR_MS = 3_600_000;

const JITTER_LIMIT_MS = 5 * 60_000;

const decodeErrorStack = Schema.decodeUnknownOption(Schema.Struct({ stack: Schema.String }));

const stackOf = (value: RejectionValue): string | null =>
  Option.getOrNull(decodeErrorStack(value))?.stack ?? null;

export class DaemonDiagnostics extends Context.Service<
  DaemonDiagnostics,
  DaemonDiagnosticsController
>()("polaris/daemon/DaemonDiagnostics") {}

export interface DaemonDiagnosticsLayerOptions {
  readonly telemetryDir: string;
  readonly settingsPath: string;
  readonly env: TelemetryEnv;
  readonly build: TelemetryBuildContext;
  readonly version: string;
  readonly performanceClass?: PerformanceClass;
  readonly request?: typeof fetch;
  readonly crashUrl?: string;
  readonly profileUrl?: string;
  readonly registrationUrl?: string;
  readonly identity?: CrashIdentityProvider;
  readonly budgets?: ProfileBudgets;
  readonly captureProfile?: ProfileCaptureFn;
  readonly captureDurationMs?: number;
  readonly profileTtlSeconds?: number;
  readonly processTarget?: ProcessErrorTarget;
  readonly jitterMs?: number;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const toRuntimeOptions = (
  options: DaemonDiagnosticsLayerOptions,
  now: () => number
): DaemonDiagnosticsOptions => {
  const out: Mutable<DaemonDiagnosticsOptions> = {
    telemetryDir: options.telemetryDir,
    version: options.version,
    channel: options.build.channel,
    now,
  };

  if (options.performanceClass !== undefined) out.performanceClass = options.performanceClass;

  if (options.request !== undefined) out.request = options.request;

  if (options.crashUrl !== undefined) out.crashUrl = options.crashUrl;

  if (options.profileUrl !== undefined) out.profileUrl = options.profileUrl;

  if (options.registrationUrl !== undefined) out.registrationUrl = options.registrationUrl;

  if (options.identity !== undefined) out.identity = options.identity;

  if (options.budgets !== undefined) out.budgets = options.budgets;

  if (options.captureProfile !== undefined) out.captureProfile = options.captureProfile;

  if (options.captureDurationMs !== undefined) out.captureDurationMs = options.captureDurationMs;

  if (options.profileTtlSeconds !== undefined) out.profileTtlSeconds = options.profileTtlSeconds;

  return out;
};

const makeLazyController = (
  options: DaemonDiagnosticsLayerOptions,
  now: () => number,
  initial: ResolvedConsent
): DaemonDiagnosticsController => {
  const crashesPath = join(options.telemetryDir, "crashes.json");
  let consent = initial;
  let runtime: DaemonDiagnosticsController | undefined;
  let loading: Promise<DaemonDiagnosticsController> | undefined;
  let closed = false;
  let pendingWork: Promise<void> = Promise.resolve();

  const purgeDisabledFiles = () => {
    if (!consent.tiers.crashReports && runtime === undefined) {
      rmSync(crashesPath, { force: true });
    }
  };

  purgeDisabledFiles();

  const load = async (): Promise<DaemonDiagnosticsController> => {
    if (runtime !== undefined) return runtime;

    loading ??= import("./index.ts").then(({ createDaemonDiagnostics }) => {
      if (closed) throw new Error("Daemon Diagnostics has stopped");
      runtime ??= createDaemonDiagnostics(toRuntimeOptions(options, now), consent);

      return runtime;
    });

    return loading;
  };

  const enqueueLazyRecord = (run: (ctrl: DaemonDiagnosticsController) => void): boolean => {
    if (!consent.tiers.crashReports || closed) return false;

    if (runtime !== undefined) {
      run(runtime);

      return true;
    }

    pendingWork = pendingWork.then(async () => {
      if (!consent.tiers.crashReports || closed) return;
      const ctrl = await load();

      if (!consent.tiers.crashReports || closed) return;
      run(ctrl);
    });

    return true;
  };

  const recordCrash = (kind: CrashKind, stack?: string | null, tag?: ErrorTag): boolean => {
    if (!consent.tiers.crashReports || closed) return false;

    if (runtime !== undefined) return runtime.recordCrash(kind, stack, tag);

    return enqueueLazyRecord((ctrl) => {
      ctrl.recordCrash(kind, stack, tag);
    });
  };

  const recordNativeSignal = (): boolean =>
    recordCrash("native-signal", null, "crash-native-signal");

  const flushCrashes = async (): Promise<number> => {
    await pendingWork;
    purgeDisabledFiles();

    if (!consent.tiers.crashReports || !consent.send || closed) return 0;

    if (runtime === undefined && !existsSync(crashesPath)) return 0;

    return (await load()).flushCrashes();
  };

  const reportBudgetBreach = async (sample: BudgetSample): Promise<ProfileBreachResult> => {
    if (!consent.tiers.cpuProfiles) return { status: "skipped", reason: "tier-off" };

    if (!consent.send) return { status: "skipped", reason: "not-sending" };

    if (closed) return { status: "skipped", reason: "aborted" };

    return (await load()).reportBudgetBreach(sample);
  };

  return {
    recordCrash,
    recordNativeSignal,
    flushCrashes,
    reportBudgetBreach,
    takeUploadedProfileId: (hour?: UtcHour): ProfileId | null =>
      consent.tiers.cpuProfiles && runtime !== undefined
        ? runtime.takeUploadedProfileId(hour)
        : null,
    pendingCrashCount: () =>
      consent.tiers.crashReports && runtime !== undefined ? runtime.pendingCrashCount() : 0,
    updateConsent: (next: ResolvedConsent) => {
      consent = next;
      runtime?.updateConsent(next);
      purgeDisabledFiles();
    },
    reset: () => {
      if (runtime !== undefined) {
        runtime.reset();

        return;
      }

      rmSync(crashesPath, { force: true });
      rmSync(join(options.telemetryDir, "profile-day"), { force: true });
    },
    stop: () => {
      closed = true;
      runtime?.stop();
    },
  };
};

const attachLazyHooks = (
  controller: DaemonDiagnosticsController,
  getConsent: () => ResolvedConsent,
  target: ProcessErrorTarget
): (() => void) => {
  const onUncaught = (error: Error) => {
    if (!getConsent().tiers.crashReports) return;

    try {
      controller.recordCrash("uncaughtException", stackOf(error));
    } catch {
      // Never throw from a crash hook.
    }
  };

  const onRejection = (reason: RejectionValue) => {
    if (!getConsent().tiers.crashReports) return;

    try {
      controller.recordCrash("unhandledRejection", stackOf(reason));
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

/** Scoped lazy `DaemonDiagnostics` Layer: zero `@noble` or `node:inspector` imports at startup. */
export const daemonDiagnosticsLayer = (options: DaemonDiagnosticsLayerOptions) =>
  Layer.effect(
    DaemonDiagnostics,
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const now = () => clock.currentTimeMillisUnsafe();
      const settings = hostTelemetryConsent(options.settingsPath, options.env, options.build);
      let current = settings.current();
      const controller = makeLazyController(options, now, current);

      const detachHooks = current.lockedOff
        ? () => {}
        : attachLazyHooks(controller, () => current, options.processTarget ?? process);

      const unsubscribe = settings.subscribe((next) => {
        current = next;
        controller.updateConsent(next);
      });

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          detachHooks();
          unsubscribe();
          controller.stop();
        })
      );

      if (!current.lockedOff) {
        const flush = Effect.tryPromise({
          try: () => controller.flushCrashes(),
          catch: () => undefined,
        }).pipe(Effect.ignore);

        const jitter = options.jitterMs ?? Math.floor(Math.random() * JITTER_LIMIT_MS);

        yield* Effect.gen(function* () {
          if (existsSync(join(options.telemetryDir, "crashes.json"))) yield* flush;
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
