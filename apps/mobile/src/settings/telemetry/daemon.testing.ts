/**
 * A fake Host for the Product telemetry page: the real effect/rpc client over in-memory handlers.
 * It relays the `productTelemetry` Client Setting like a Daemon with a Desktop App connected (or
 * fails like one without), and answers `telemetry.*` as the test asks.
 */
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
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
import { type TelemetryClient, TelemetryPageRpcs } from "./source.ts";

export interface FakeTelemetryHost {
  readonly client: TelemetryClient;
  /** What the Desktop App holds now; null when none is connected. */
  readonly stored: () => ProductTelemetrySettings | null;
  readonly writes: () => number;
}

export interface FakeTelemetryOptions {
  /** Null: no Desktop App connected, so client-scope reads and writes fail. */
  readonly setting?: ProductTelemetrySettings | null;
  readonly status?: TelemetryStatus | "not-implemented";
  /** "refused": a Linked Device may not read it (deviceGrants `local`). */
  readonly lastReport?: TelemetryLastReport | null | "refused";
}

const descriptor = describeSetting(PRODUCT_TELEMETRY_SETTING_KEY, ProductTelemetrySetting);

const decode = Schema.decodeUnknownSync(ProductTelemetrySetting);

const encode = Schema.encodeSync(ProductTelemetrySetting);

export const fakeTelemetryHost = (options: FakeTelemetryOptions = {}) =>
  Effect.gen(function* () {
    let stored =
      options.setting === undefined ? DEFAULT_PRODUCT_TELEMETRY_SETTINGS : options.setting;

    let writes = 0;

    const noClient = (key: string) => new SettingsError({ key, message: "no Client connected" });

    const entry = (value: ProductTelemetrySettings) => ({
      ...descriptor,
      scope: "client" as const,
      value: encode(value),
      overridden: true,
    });

    const handlers = TelemetryPageRpcs.toLayer({
      "settings.list": () => Effect.succeed(stored === null ? [] : [entry(stored)]),
      "settings.describe": ({ key }) => Effect.succeed({ ...descriptor, key }),
      "settings.get": ({ key }) =>
        stored === null ? Effect.fail(noClient(key)) : Effect.succeed(entry(stored)),
      "settings.set": ({ key, value }) => {
        if (stored === null) return Effect.fail(noClient(key));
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

    const host: FakeTelemetryHost = { client, stored: () => stored, writes: () => writes };

    return host;
  });
