import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  TelemetryError,
  type TelemetryInstallationIds,
  type TelemetryLastReport,
  type TelemetryStatus,
} from "@polaris/protocol";
import type { HourlyTelemetryReport } from "@polaris/telemetry/report";
import type {
  ResolvedConsent,
  TelemetryBuildContext,
  TelemetryEnv,
} from "@polaris/telemetry/consent";
import { Clock, Context, Effect, Layer, Option, Schedule } from "effect";
import { hostSettingsPath } from "../../settings/index.ts";
import { polarisHome } from "../../paths.ts";
import { VERSION } from "../../service/platform.ts";
import {
  daemonTelemetryBuild,
  hostTelemetryConsent,
  telemetryTiersReduced,
} from "../consent/index.ts";
import type { createDelivery, DeliveryOptions } from "./delivery.ts";

export type HourlyReportDraft = Omit<HourlyTelemetryReport, "installationId">;

export class DaemonTelemetrySource extends Context.Service<
  DaemonTelemetrySource,
  {
    readonly collect: (
      now: number,
      consent: ResolvedConsent
    ) => Effect.Effect<ReadonlyArray<HourlyReportDraft>>;
    readonly consentChanged?: (consent: ResolvedConsent) => void;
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

interface LiveOptions extends Omit<DeliveryOptions, "now"> {
  readonly settingsPath: string;
  readonly env: TelemetryEnv;
  readonly build: TelemetryBuildContext;
  readonly version: string;
  readonly jitterMs?: number;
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

const live = (options: LiveOptions) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const now = () => clock.currentTimeMillisUnsafe();
    const source = Option.getOrUndefined(yield* Effect.serviceOption(DaemonTelemetrySource));
    const runSource = Effect.runPromiseWith(yield* Effect.context<never>());
    const settings = hostTelemetryConsent(options.settingsPath, options.env, options.build);
    let consent = settings.current();
    let delivery: ReturnType<typeof createDelivery> | undefined;
    let closed = false;
    let purgePending = !consent.tiers.usageMetrics;

    const purge = () => {
      if (!purgePending) return;
      rmSync(options.queuePath, { force: true });
      purgePending = false;
    };

    const changed = (next: ResolvedConsent) => {
      if (delivery === undefined && telemetryTiersReduced(consent, next)) purgePending = true;
      consent = next;

      try {
        delivery?.updateConsent(consent);
        purge();
      } catch {
        // The purge stays pending. No Reports can be sent until it succeeds.
      }

      source?.consentChanged?.(next);
    };

    const unsubscribe = settings.subscribe(changed);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed = true;
        unsubscribe();
        delivery?.stop();
      })
    );
    changed(consent);

    const load = async () => {
      purge();

      if (delivery !== undefined) return delivery;
      const { createDelivery } = await import("./delivery.ts");

      if (closed) throw new Error("Product Telemetry has stopped");
      purge();
      delivery ??= createDelivery({ ...options, now }, consent);

      return delivery;
    };

    const tick = operation(
      "storage",
      "Could not process this hour's Telemetry Reports.",
      async () => {
        purge();

        if (!consent.tiers.usageMetrics) return;
        const sender = await load();
        await sender.tick({
          collect: async (at, heartbeatDue) => {
            const reports =
              source === undefined ? [] : await runSource(source.collect(at, consent));

            if (reports.length > 0 || !heartbeatDue) return reports;
            const { heartbeatReport } = await import("./heartbeat.ts");
            const heartbeat = heartbeatReport(options.version, options.build.channel, at);

            return heartbeat === null ? [] : [heartbeat];
          },
        });
      }
    ).pipe(Effect.catchTag("TelemetryError", (error) => Effect.logWarning(error.message)));

    if (!consent.lockedOff) {
      const jitter = options.jitterMs ?? Math.floor(Math.random() * jitterLimitMs);
      yield* Effect.sleep(firstTelemetryDelay(now(), jitter)).pipe(
        Effect.andThen(Effect.repeat(tick, Schedule.spaced(hourMs))),
        Effect.forkScoped
      );
    }

    return DaemonTelemetry.of({
      status: operation("storage", "Could not read Product Telemetry status.", async () => {
        purge();

        if (!consent.tiers.usageMetrics) return disabledStatus(consent);

        if (delivery === undefined && !existsSync(options.queuePath))
          return disabledStatus(consent);

        return (await load()).status();
      }),
      lastReport: (includeId) =>
        operation("storage", "Could not read the last Telemetry Report.", async () => {
          purge();

          if (!consent.tiers.usageMetrics) return null;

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
        async () => (await load()).reset()
      ),
    });
  });

export const daemonTelemetryLayer = (options: LiveOptions) =>
  Layer.effect(DaemonTelemetry, live(options));

export const DaemonTelemetryLive = Layer.unwrap(
  Effect.sync(() =>
    daemonTelemetryLayer({
      queuePath: join(polarisHome(), "telemetry", "reports.json"),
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
