/** Consent-scoped Daemon Diagnostics wiring (ADR 0142). */
import { existsSync, rmSync, statSync } from "node:fs";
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
import type { ProcessErrorTarget } from "./fatal.ts";
import type {
  DaemonDiagnosticsController,
  DaemonDiagnosticsOptions,
  ProfileBreachResult,
} from "./index.ts";
import { observeProfileBudget, type BudgetObservation } from "./measure.ts";

const ignoreDiagnosticsError = () => {};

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
  readonly budgetObservation?: BudgetObservation;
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

  let crashPurgePending = !initial.tiers.crashReports;
  let profilePurgePending = !initial.tiers.cpuProfiles;

  const purgeCrashes = () => {
    if (!crashPurgePending) return;

    if (queue === undefined) rmSync(crashesPath, { force: true });
    else queue.clear();
    crashPurgePending = false;
  };

  const purgeProfile = async () => {
    if (!profilePurgePending) return;

    if (statSync(profilePath, { throwIfNoEntry: false }) === undefined) {
      profilePurgePending = false;

      return;
    }

    profileCleanup ??= import("./profileBudget.ts")
      .then(function clearPendingProfile({ profileDayStore }) {
        profileDayStore(profilePath).clearPending();
        profilePurgePending = false;
      })
      .finally(function profileCleanupDone() {
        profileCleanup = undefined;
      });

    return profileCleanup;
  };

  const load = async (): Promise<DaemonDiagnosticsController> => {
    if (runtime !== undefined) return runtime;

    const [{ createDaemonDiagnostics }, files] = await Promise.all([
      import("./index.ts"),
      crashFiles(),
    ]);

    await purgeProfile();

    if (closed) throw new Error("Daemon Diagnostics has stopped");
    purgeCrashes();

    return (runtime ??= createDaemonDiagnostics(
      { ...options, now, channel: options.build.channel, crashQueue: files },
      consent
    ));
  };

  const syncMonitor = async () => {
    if (!monitorEnabled()) {
      detachMonitor?.();
      detachMonitor = undefined;

      return;
    }

    if (detachMonitor !== undefined) return;

    // A fatal error can end the process immediately after the listener returns.
    const [files, scrub, { monitorFatalErrors }] = await Promise.all([
      queue ?? crashFiles(),
      writer ?? import("./scrub.ts"),
      import("./fatal.ts"),
    ]);

    const { buildCrashReport, classifyCrashTag, currentPerformanceClass } = (writer ??= scrub);

    if (monitorEnabled()) {
      purgeCrashes();
      detachMonitor ??= monitorFatalErrors((kind, stack) => {
        if (!monitorEnabled()) return false;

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
      .then(async function runPendingWork() {
        if (at !== generation || !active()) return;
        const ctrl = await load();

        if (at === generation && active()) ctrl.recordCrash(kind, stack, tag);
      })
      .catch(ignoreDiagnosticsError);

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

      if (!monitorEnabled() || at !== generation) return 0;
      purgeCrashes();
      const ctrl = runtime ?? (existsSync(crashesPath) ? await load() : undefined);

      if (!monitorEnabled() || at !== generation) return 0;
      const sent = (await ctrl?.flushCrashes()) ?? 0;
      await syncMonitor();

      return sent;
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

      if (!monitorEnabled()) void syncMonitor().catch(ignoreDiagnosticsError);

      if (runtime !== undefined) runtime.updateConsent(next);
      else {
        if (!next.tiers.crashReports) crashPurgePending = true;

        if (!next.tiers.cpuProfiles) profilePurgePending = true;
        void purgeProfile().catch(ignoreDiagnosticsError);
        purgeCrashes();
      }

      void syncMonitor().catch(ignoreDiagnosticsError);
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
        await syncMonitor().catch(ignoreDiagnosticsError);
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
        store === undefined
          ? Effect.void
          : observeProfileBudget(store, controller, options.budgets, options.budgetObservation)
      );

      const change = (next: ResolvedConsent) => {
        const enabled = store !== undefined && next.send && next.tiers.cpuProfiles;

        if (!enabled) observe(false);

        try {
          controller.updateConsent(next);
        } finally {
          if (enabled) observe(true);
        }
      };

      const unsubscribe = settings.subscribe(change);

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          observe(false);
          unsubscribe();
          controller.stop();
        })
      );
      yield* Effect.try(() => change(initial)).pipe(Effect.ignore);
      yield* Effect.tryPromise(syncMonitor).pipe(Effect.ignore);

      return DaemonDiagnostics.of(controller);
    })
  );
