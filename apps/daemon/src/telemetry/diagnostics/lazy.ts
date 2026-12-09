/** Consent-scoped Daemon Diagnostics wiring (ADR 0142). */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  ResolvedConsent,
  TelemetryBuildContext,
  TelemetryEnv,
} from "@polaris/telemetry/consent";
import type { ProfileId } from "@polaris/telemetry/report";
import { Clock, Context, Effect, Layer, Option } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { hostTelemetryConsent } from "../consent/index.ts";
import { consentActivity } from "./activity.ts";
import type { CrashQueue } from "./crashQueue.ts";
import { monitorFatalErrors, type ProcessErrorTarget } from "./fatal.ts";
import type {
  DaemonDiagnosticsController,
  DaemonDiagnosticsOptions,
  ProfileBreachResult,
} from "./index.ts";
import { observeProfileBudget } from "./measure.ts";

interface DiagnosticsWiring extends DaemonDiagnosticsController {
  readonly peekProfileForReport: () => Promise<ProfileId | null>;
  readonly profileQueued: (profile: ProfileId) => void;
  readonly resetWithIdentity: <A>(rotate: () => Promise<A>) => Promise<A>;
}

export class DaemonDiagnostics extends Context.Service<DaemonDiagnostics, DiagnosticsWiring>()(
  "polaris/daemon/DaemonDiagnostics"
) {}

export interface DaemonDiagnosticsLayerOptions extends Omit<
  DaemonDiagnosticsOptions,
  "now" | "channel" | "crashQueue"
> {
  readonly settingsPath: string;
  readonly env: TelemetryEnv;
  readonly build: TelemetryBuildContext;
  readonly processTarget?: ProcessErrorTarget;
}

const makeLazyController = (
  options: DaemonDiagnosticsLayerOptions,
  now: () => number,
  initial: ResolvedConsent
) => {
  const crashesPath = join(options.telemetryDir, "crashes.json");
  const profilePath = join(options.telemetryDir, "profile-day");
  let consent = initial;
  let runtime: DaemonDiagnosticsController | undefined;
  let loading: Promise<DaemonDiagnosticsController> | undefined;
  let queue: CrashQueue | undefined;
  let writer: typeof import("./scrub.ts") | undefined;
  let closed = false;
  let resetting = false;
  let generation = 0;
  let detachMonitor: (() => void) | undefined;
  let pendingWork: Promise<void> = Promise.resolve();
  let profileCleanup: Promise<void> | undefined;

  const active = () => !closed && !resetting;
  const monitorEnabled = () => active() && consent.send && consent.tiers.crashReports;

  const crashFiles = async () => {
    const { crashQueue } = await import("./crashQueue.ts");

    return (queue ??= crashQueue(crashesPath));
  };

  const purgeDisabledFiles = () => {
    if (!consent.tiers.crashReports && runtime === undefined) {
      if (queue === undefined) rmSync(crashesPath, { force: true });
      else queue.clear();
    }

    if (!consent.tiers.cpuProfiles && runtime === undefined && existsSync(profilePath)) {
      profileCleanup ??= import("./profileBudget.ts")
        .then(({ profileDayStore }) => {
          profileDayStore(profilePath).clearPending();
        })
        .catch(() => {})
        .finally(() => {
          profileCleanup = undefined;
        });
    }
  };

  const load = (): Promise<DaemonDiagnosticsController> => {
    loading ??= Promise.all([import("./index.ts"), crashFiles(), profileCleanup]).then(
      ([{ createDaemonDiagnostics }, files]) => {
        if (closed) throw new Error("Daemon Diagnostics has stopped");
        runtime = createDaemonDiagnostics(
          {
            ...options,
            now,
            channel: options.build.channel,
            crashQueue: files,
          },
          consent
        );

        return runtime;
      }
    );

    return loading;
  };

  const syncMonitor = async () => {
    if (!monitorEnabled()) {
      detachMonitor?.();
      detachMonitor = undefined;

      return;
    }

    if (detachMonitor !== undefined) return;
    // A fatal error can end the process immediately after the listener returns.
    const files = queue ?? (await crashFiles());

    const { buildCrashReport, classifyCrashTag, currentPerformanceClass } = (writer ??=
      await import("./scrub.ts"));

    if (monitorEnabled()) {
      detachMonitor ??= monitorFatalErrors((kind, stack) => {
        const report = buildCrashReport({
          tag: classifyCrashTag(kind),
          stack,
          processKind: "daemon",
          appVersion: options.version,
          channel: options.build.channel,
          nowMs: now(),
          performanceClass: options.performanceClass ?? currentPerformanceClass(),
        });

        return report !== null && files.enqueue(report, now());
      }, options.processTarget ?? process);
    }
  };

  const recordCrash: DaemonDiagnosticsController["recordCrash"] = (kind, stack, tag) => {
    if (!consent.tiers.crashReports || !active()) return false;

    if (runtime !== undefined) return runtime.recordCrash(kind, stack, tag);
    const at = generation;

    pendingWork = pendingWork
      .then(async () => {
        if (at !== generation || !active()) return;
        const ctrl = await load();

        if (at === generation && active()) ctrl.recordCrash(kind, stack, tag);
      })
      .catch(() => {});

    return true;
  };

  const reset = () => {
    generation += 1;

    if (runtime !== undefined) {
      runtime.reset();

      return;
    }

    if (queue === undefined) rmSync(crashesPath, { force: true });
    else queue.clear();
    rmSync(profilePath, { force: true });
  };

  const controller: DiagnosticsWiring = {
    recordCrash,
    recordNativeSignal: () => recordCrash("native-signal", null, "crash-native-signal"),
    flushCrashes: async () => {
      const at = generation;
      await pendingWork;

      if (!monitorEnabled() || at !== generation || !existsSync(crashesPath)) return 0;
      const ctrl = await load();

      return monitorEnabled() && at === generation ? ctrl.flushCrashes() : 0;
    },
    reportBudgetBreach: async (sample): Promise<ProfileBreachResult> => {
      if (!consent.tiers.cpuProfiles) return { status: "skipped", reason: "tier-off" };

      if (!consent.send) return { status: "skipped", reason: "not-sending" };

      if (!active()) return { status: "skipped", reason: "aborted" };
      const at = generation;
      const ctrl = await load();

      return at === generation && active()
        ? ctrl.reportBudgetBreach(sample)
        : { status: "skipped", reason: "aborted" };
    },
    takeUploadedProfileId: (hour) =>
      active() ? (runtime?.takeUploadedProfileId(hour) ?? null) : null,
    peekProfileForReport: async () => {
      if (!active() || !consent.send || !consent.tiers.cpuProfiles || !existsSync(profilePath))
        return null;
      const at = generation;
      const ctrl = await load();

      return at === generation && active() ? ctrl.peekUploadedProfileId() : null;
    },
    peekUploadedProfileId: () => (active() ? (runtime?.peekUploadedProfileId() ?? null) : null),
    profileQueued: (profile) => runtime?.profileQueued(profile),
    pendingCrashCount: () => (consent.tiers.crashReports ? (queue?.read(now()).length ?? 0) : 0),
    updateConsent: (next) => {
      if (
        (consent.send && !next.send) ||
        (consent.tiers.crashReports && !next.tiers.crashReports) ||
        (consent.tiers.cpuProfiles && !next.tiers.cpuProfiles)
      )
        generation += 1;
      consent = next;
      runtime?.updateConsent(next);
      purgeDisabledFiles();
      void syncMonitor().catch(() => {});
    },
    reset,
    resetWithIdentity: async (rotate) => {
      resetting = true;
      detachMonitor?.();
      detachMonitor = undefined;

      try {
        reset();

        return await rotate();
      } finally {
        resetting = false;
        void syncMonitor().catch(() => {});
      }
    },
    stop: () => {
      closed = true;
      detachMonitor?.();
      runtime?.stop();
    },
  };

  return { controller, syncMonitor };
};

/** Mounts Diagnostics and only observes live budget measurements while profiles are permitted. */
export const daemonDiagnosticsLayer = (options: DaemonDiagnosticsLayerOptions) =>
  Layer.effect(
    DaemonDiagnostics,
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const store = Option.getOrUndefined(yield* Effect.serviceOption(EventStore));
      const settings = hostTelemetryConsent(options.settingsPath, options.env, options.build);
      const initial = settings.current();

      const { controller, syncMonitor } = makeLazyController(
        options,
        () => clock.currentTimeMillisUnsafe(),
        initial
      );

      const observe = yield* consentActivity(
        store === undefined ? Effect.void : observeProfileBudget(store, controller, options.budgets)
      );

      const change = (next: ResolvedConsent) => {
        controller.updateConsent(next);
        observe(store !== undefined && next.send && next.tiers.cpuProfiles);
      };

      const unsubscribe = settings.subscribe(change);

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          observe(false);
          unsubscribe();
          controller.stop();
        })
      );
      change(initial);
      yield* Effect.tryPromise(syncMonitor).pipe(Effect.ignore);

      return DaemonDiagnostics.of(controller);
    })
  );
