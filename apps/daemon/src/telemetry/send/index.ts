import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  TelemetryError,
  type TelemetryInstallationIds,
  type TelemetryLastReport,
  type TelemetryStatus,
  type TelemetryTiers,
} from "@polaris/protocol";
import type { OutgoingHourlyReport } from "@polaris/telemetry/report";
import {
  intersectTiers,
  resolveConsent,
  type ResolvedConsent,
  type TelemetryBuildContext,
  type TelemetryEnv,
} from "@polaris/telemetry/consent";
import { Clock, Context, Effect, Layer, Option, Schedule } from "effect";
import { consentActivity } from "../diagnostics/activity.ts";
import {
  DaemonDiagnostics,
  daemonDiagnosticsLayer,
  type DaemonDiagnosticsLayerOptions,
} from "../diagnostics/lazy.ts";
import { deferIdentity } from "../diagnostics/identity.ts";
import type { PendingProfile } from "../diagnostics/profileBudget.ts";
import { hostSettingsPath } from "../../settings/index.ts";
import { polarisHome } from "../../paths.ts";
import type { LoadServedModels } from "../servedModels.ts";
import { VERSION } from "../../service/platform.ts";
import {
  daemonTelemetryBuild,
  hostTelemetryConsent,
  telemetryTiersReduced,
} from "../consent/index.ts";
import type {
  createDelivery,
  DeliveryOptions,
  ReportDraft,
  SenderIdentity,
} from "@polaris/telemetry/send";

export type HourlyReportDraft = Omit<OutgoingHourlyReport, "installationId">;

export class DaemonTelemetrySource extends Context.Service<
  DaemonTelemetrySource,
  {
    readonly collect: (
      now: number,
      consent: ResolvedConsent
    ) => Effect.Effect<ReadonlyArray<HourlyReportDraft>>;
    readonly consentChanged?: (consent: ResolvedConsent) => void;
    readonly reset?: () => void;
  }
>()("polaris/daemon/DaemonTelemetrySource") {}

export class DaemonTelemetry extends Context.Service<
  DaemonTelemetry,
  {
    readonly status: Effect.Effect<TelemetryStatus, TelemetryError>;
    readonly lastReport: (
      includeId: boolean
    ) => Effect.Effect<TelemetryLastReport | null, TelemetryError>;
    readonly installationIds: Effect.Effect<TelemetryInstallationIds, TelemetryError>;
    readonly resetInstallationIds: Effect.Effect<TelemetryInstallationIds, TelemetryError>;
  }
>()("polaris/daemon/DaemonTelemetry") {}

interface LiveOptions extends Omit<DeliveryOptions, "now" | "identity"> {
  readonly identity?: SenderIdentity;
  readonly settingsPath: string;
  readonly env: TelemetryEnv;
  readonly build: TelemetryBuildContext;
  readonly version: string;
  readonly jitterMs?: number;
  readonly onTickComplete?: () => void;
  /** Refreshed on the hourly tick while Reports may be sent (ADR 0172). */
  readonly servedModels?: LoadServedModels;
}

const hourMs = 3_600_000;

const jitterLimitMs = 5 * 60_000;

export const firstTelemetryDelay = (now: number, jitterMs: number) =>
  hourMs - (now % hourMs) + jitterMs;

const operation = <A>(reason: "storage" | "identity", message: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: () => new TelemetryError({ reason, message }) });

const disabledStatus = ({ state, reason, tiers, lockedOff }: ResolvedConsent): TelemetryStatus => ({
  state,
  reason,
  tiers,
  lockedOff,
  lastReportHour: null,
  queuedReports: 0,
});

const reportsEnabled = (consent: ResolvedConsent) =>
  consent.tiers.usageMetrics || (consent.send && consent.tiers.cpuProfiles);

const ignorePurgeError = () => {};

// The hour's Usage Metrics have already left the collector, so they are queued without it.
const noProfile = () => null;

const queueKept = (tiers: TelemetryTiers) => tiers.usageMetrics || tiers.cpuProfiles;

/** Attach the pointer to the hour its CPU Profile was uploaded in, adding that hour if needed. */
const addProfile = async (
  reports: ReadonlyArray<HourlyReportDraft>,
  { id: cpuProfileId, hour }: PendingProfile,
  options: LiveOptions,
  at: number
): Promise<ReadonlyArray<HourlyReportDraft>> => {
  if (reports.some((draft) => draft.hour === hour))
    return reports.map((draft) => (draft.hour === hour ? { ...draft, cpuProfileId } : draft));

  const { heartbeatReport } = await import("./heartbeat.ts");
  const base = heartbeatReport(options.version, options.build.channel, at);

  return base === null
    ? reports
    : [
        ...reports,
        {
          ...base,
          hour,
          kind: "hourly",
          processKind: "daemon",
          histograms: {},
          usage: [],
          features: [],
          onboarding: [],
          errors: [],
          cpuProfileId,
        },
      ];
};

const live = (options: LiveOptions) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const now = () => clock.currentTimeMillisUnsafe();
    const diagnostics = Option.getOrUndefined(yield* Effect.serviceOption(DaemonDiagnostics));
    const source = Option.getOrUndefined(yield* Effect.serviceOption(DaemonTelemetrySource));
    const runSource = Effect.runPromiseWith(yield* Effect.context<never>());
    const settings = hostTelemetryConsent(options.settingsPath, options.env, options.build);
    let consent = settings.current();
    let delivery: ReturnType<typeof createDelivery> | undefined;
    let closed = false;
    let listFetch: AbortController | undefined;
    let resetPending: Promise<TelemetryInstallationIds> | undefined;
    /** What the queue file must be cut down to before a sender has loaded to do it. */
    let purgeTo: TelemetryTiers | undefined = queueKept(consent.tiers) ? undefined : consent.tiers;

    const purge = () => {
      if (purgeTo === undefined || queueKept(purgeTo)) return;
      rmSync(options.queuePath, { force: true });
      purgeTo = undefined;
    };

    const load = async () => {
      purge();

      if (delivery !== undefined) return delivery;
      const { createDelivery, identityFiles } = await import("@polaris/telemetry/send");

      if (closed) throw new Error("Product Telemetry has stopped");

      if (delivery !== undefined) return delivery;
      purge();
      delivery = createDelivery(
        {
          ...options,
          now,
          identity: options.identity ?? identityFiles(dirname(options.queuePath), now),
        },
        { ...consent, tiers: purgeTo ?? consent.tiers }
      );
      // The sender owns the purge from here, and retries it if this one fails.
      purgeTo = undefined;
      delivery.updateConsent(consent);

      return delivery;
    };

    const collect = async (
      at: number,
      heartbeatDue: boolean
    ): Promise<ReadonlyArray<ReportDraft>> => {
      const reports =
        source !== undefined && consent.tiers.usageMetrics
          ? await runSource(source.collect(at, consent))
          : [];

      const profile = await diagnostics?.peekProfileForReport(at).catch(noProfile);

      if (profile != null) return addProfile(reports, profile, options, at);

      if (reports.length > 0 || !heartbeatDue || !consent.tiers.usageMetrics) return reports;
      const { heartbeatReport } = await import("./heartbeat.ts");
      const heartbeat = heartbeatReport(options.version, options.build.channel, at);

      return heartbeat === null ? [] : [heartbeat];
    };

    const refreshModels = async () => {
      if (!consent.send || !consent.tiers.usageMetrics || closed) return;
      const served = await options.servedModels?.();

      if (served === undefined || !consent.send || !consent.tiers.usageMetrics || closed) return;
      listFetch = new AbortController();
      await served.refresh(listFetch.signal);
    };

    const send = operation(
      "storage",
      "Could not process this hour's Telemetry Reports.",
      async () => {
        purge();

        if (resetPending !== undefined || !reportsEnabled(consent)) return;
        await refreshModels();

        if (resetPending !== undefined || !reportsEnabled(consent)) return;
        const sender = await load();

        if (resetPending === undefined)
          await sender.tick(
            diagnostics === undefined
              ? { collect }
              : { collect, onProfileQueued: diagnostics.profileQueued }
          );
      }
    ).pipe(Effect.catchTag("TelemetryError", (error) => Effect.logWarning(error.message)));

    const flush = Effect.tryPromise(() => diagnostics?.flushCrashes() ?? Promise.resolve(0)).pipe(
      Effect.ignore
    );

    const tick = Effect.all([send, flush], { concurrency: "unbounded", discard: true }).pipe(
      Effect.tap(() => Effect.sync(() => options.onTickComplete?.()))
    );

    let jitter = options.jitterMs;

    const schedule = yield* consentActivity(
      Effect.suspend(() => {
        jitter ??= Math.floor(Math.random() * jitterLimitMs);

        return Effect.sleep(firstTelemetryDelay(now(), jitter)).pipe(
          Effect.andThen(Effect.repeat(tick, Schedule.spaced(hourMs))),
          Effect.asVoid
        );
      })
    );

    const changed = (next: ResolvedConsent) => {
      if (delivery === undefined && telemetryTiersReduced(consent, next))
        purgeTo = intersectTiers(purgeTo ?? consent.tiers, next.tiers);
      consent = next;

      if (!next.send || !next.tiers.usageMetrics) listFetch?.abort();

      try {
        delivery?.updateConsent(consent);
        purge();
      } catch {
        // The purge stays pending. No Reports can be sent until it succeeds.
      }

      if (purgeTo !== undefined && queueKept(purgeTo) && existsSync(options.queuePath))
        void load().catch(ignorePurgeError);

      source?.consentChanged?.(next);
      schedule(
        reportsEnabled(consent) ||
          (diagnostics !== undefined && consent.send && consent.tiers.crashReports)
      );
    };

    const unsubscribe = settings.subscribe(changed);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed = true;
        listFetch?.abort();
        schedule(false);
        unsubscribe();
        delivery?.stop();
      })
    );
    changed(consent);

    return DaemonTelemetry.of({
      status: operation("storage", "Could not read Product Telemetry status.", async () => {
        purge();

        if (!reportsEnabled(consent)) return disabledStatus(consent);

        if (delivery === undefined && !existsSync(options.queuePath))
          return disabledStatus(consent);

        return (await load()).status();
      }),
      lastReport: (includeId) =>
        operation("storage", "Could not read the last Telemetry Report.", async () => {
          purge();

          if (!reportsEnabled(consent)) return null;

          if (delivery === undefined && !existsSync(options.queuePath)) return null;

          return (await load()).lastReport(includeId);
        }),
      installationIds: operation(
        "identity",
        "Could not read the Daemon's Installation ID.",
        async () => {
          if (
            delivery === undefined &&
            !existsSync(join(dirname(options.queuePath), "identity.json"))
          )
            return { ids: [] };

          return (await load()).ids();
        }
      ),
      resetInstallationIds: operation(
        "identity",
        "Could not reset the Daemon's Installation ID.",
        () => {
          if (resetPending !== undefined) return resetPending;
          delivery?.stop();

          const rotate = async () => {
            const ids = await (await load()).reset();
            source?.reset?.();

            return ids;
          };

          resetPending = (diagnostics?.resetWithIdentity(rotate) ?? rotate()).finally(
            function resetDone() {
              resetPending = undefined;
            }
          );

          return resetPending;
        }
      ),
    });
  });

export const daemonTelemetryLayer = (options: LiveOptions) =>
  Layer.effect(DaemonTelemetry, live(options));

/** One sender clock and identity for both Usage Metrics and Diagnostics. */
export const daemonTelemetryWithDiagnostics = (
  options: LiveOptions,
  diagnostics: Partial<
    Omit<
      DaemonDiagnosticsLayerOptions,
      "settingsPath" | "env" | "build" | "telemetryDir" | "version" | "identity"
    >
  > = {}
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const telemetryDir = dirname(options.queuePath);

      const identity =
        options.identity ?? deferIdentity(telemetryDir, () => clock.currentTimeMillisUnsafe());

      return daemonTelemetryLayer({ ...options, identity }).pipe(
        Layer.provideMerge(
          daemonDiagnosticsLayer({
            ...options,
            ...diagnostics,
            telemetryDir,
            identity,
          })
        )
      );
    })
  );

export const DaemonTelemetryLive = Layer.unwrap(
  Effect.gen(function* () {
    const env = {
      CI: process.env.CI,
      DO_NOT_TRACK: process.env.DO_NOT_TRACK,
      POLARIS_TELEMETRY: process.env.POLARIS_TELEMETRY,
    };

    const build = daemonTelemetryBuild();
    const clock = yield* Clock.Clock;
    let served: ReturnType<LoadServedModels> | undefined;

    const openServed = async () => {
      const { servedModels } = await import("../servedModels.ts");

      return servedModels({
        path: join(polarisHome(), "telemetry", "models.json"),
        now: () => clock.currentTimeMillisUnsafe(),
      });
    };

    const loadServed: LoadServedModels = () => (served ??= openServed());

    const telemetry = daemonTelemetryWithDiagnostics({
      queuePath: join(polarisHome(), "telemetry", "reports.json"),
      settingsPath: hostSettingsPath(),
      env,
      build,
      version: VERSION,
      servedModels: loadServed,
    });

    if (resolveConsent(null, env, build).lockedOff) return telemetry;

    // A Host Setting can arm collection synchronously, including while the notice is held.
    const { daemonTelemetrySourceLayer } = yield* Effect.promise(() => import("../collector.ts"));

    return telemetry.pipe(Layer.provide(daemonTelemetrySourceLayer({ servedModels: loadServed })));
  })
);
