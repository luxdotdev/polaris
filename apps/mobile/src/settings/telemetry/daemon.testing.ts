/**
 * A fake Host for the Product telemetry page: the real effect/rpc client over in-memory handlers.
 * It holds `productTelemetry` as the Host Setting D2 registers (a Daemon before it answers
 * NotFound), and answers `telemetry.*` as the test asks.
 */
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  NotFound,
  NotGranted,
  PRODUCT_TELEMETRY_SETTING_KEY,
  ProductTelemetrySetting,
  type ProductTelemetrySettings,
  SettingsError,
  type TelemetryLastReport,
  TelemetryNotImplemented,
  type TelemetryStatus,
  UserAccessGate,
  describeSetting,
} from "@polaris/protocol";
import { Effect, Layer, Schema } from "effect";
import { RpcTest } from "effect/rpc";
import type { PreferenceStorage } from "../../push/preference.ts";
import { type SettingHost, type TelemetryClient, TelemetryPageRpcs } from "./source.ts";

export interface FakeTelemetryHost {
  readonly client: TelemetryClient;
  /** As `HostConnection` gives it to the page. */
  readonly host: SettingHost;
  /** What this Host's Daemon holds now; null on one that predates the setting. */
  readonly stored: () => ProductTelemetrySettings | null;
  readonly writes: () => number;
}

export interface FakeTelemetryOptions {
  /** Null: a Daemon before D2, which doesn't know the key. */
  readonly setting?: ProductTelemetrySettings | null;
  readonly status?: TelemetryStatus | "not-implemented";
  /** "refused": a Linked Device may not read it (deviceGrants `local`). */
  readonly lastReport?: TelemetryLastReport | null | "refused";
}

const descriptor = describeSetting(PRODUCT_TELEMETRY_SETTING_KEY, ProductTelemetrySetting);

const decode = Schema.decodeUnknownSync(ProductTelemetrySetting);

const encode = Schema.encodeSync(ProductTelemetrySetting);

export const fakeTelemetryHost = (hostId: string, options: FakeTelemetryOptions = {}) =>
  Effect.gen(function* () {
    let stored =
      options.setting === undefined ? DEFAULT_PRODUCT_TELEMETRY_SETTINGS : options.setting;

    let writes = 0;

    const unknown = (key: string) => new NotFound({ what: "setting", id: key });

    // The phone has no Client Settings to reach: a Host without a Desktop App answers this.
    const noClient = (key: string) => new SettingsError({ key, message: "no Client connected" });

    const entry = (value: ProductTelemetrySettings) => ({
      ...descriptor,
      scope: "host" as const,
      value: encode(value),
      overridden: true,
    });

    const handlers = TelemetryPageRpcs.toLayer({
      "settings.list": () => Effect.succeed(stored === null ? [] : [entry(stored)]),
      "settings.describe": ({ key }) => Effect.succeed({ ...descriptor, key }),
      "settings.get": ({ key, scope }) => {
        if (scope === "client") return Effect.fail(noClient(key));

        return stored === null ? Effect.fail(unknown(key)) : Effect.succeed(entry(stored));
      },
      "settings.set": ({ key, value, scope }) => {
        if (scope === "client") return Effect.fail(noClient(key));

        if (stored === null) return Effect.fail(unknown(key));
        stored = decode(value);
        writes += 1;

        return Effect.succeed(entry(stored));
      },
      "telemetry.status": () =>
        options.status === undefined || options.status === "not-implemented"
          ? Effect.fail(
              new TelemetryNotImplemented({ rpc: "telemetry.status", message: "not yet" })
            )
          : Effect.succeed(options.status),
      "telemetry.lastReport": () =>
        options.lastReport === "refused"
          ? Effect.die(new NotGranted({ what: "telemetry.lastReport", needed: null }))
          : Effect.succeed(options.lastReport ?? null),
      "telemetry.installationIds": () => Effect.succeed({ ids: [] }),
      "telemetry.resetInstallationIds": () => Effect.succeed({ ids: [] }),
    });

    const client = yield* RpcTest.makeClient(TelemetryPageRpcs).pipe(
      Effect.provide(
        Layer.merge(
          handlers,
          Layer.succeed(UserAccessGate, (effect) => effect)
        )
      )
    );

    const fake: FakeTelemetryHost = {
      client,
      host: { hostId, run: (call) => Effect.runPromise(call(client)) },
      stored: () => stored,
      writes: () => writes,
    };

    return fake;
  });

/** Device storage in memory; share one between two consents to model an app restart. */
export const memoryStorage = (): PreferenceStorage => {
  let value: string | null = null;

  return {
    load: async () => value,
    save: async (next) => {
      value = next;
    },
  };
};
