/**
 * Product telemetry consent and per-Host status, from the phone. Each Host's Daemon holds the
 * `productTelemetry` Host Setting; the phone writes it to every Host, as the Desktop App does.
 */
import {
  PRODUCT_TELEMETRY_SETTING_KEY,
  ProductTelemetrySettings,
  SettingsRpcs,
  type TelemetryLastReport,
  TelemetryRpcs,
  gateUserRpcs,
} from "@polaris/protocol";
import { Cause, Effect, Option, Schema } from "effect";
import type { RpcClient, RpcGroup } from "effect/rpc";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import { type HostTelemetry, type SettingAccess, withoutMore } from "./model.ts";

/** The RPCs this page calls, behind the user gate as on `DaemonRpcs`; a `DaemonClient` is one. */
export const TelemetryPageRpcs = gateUserRpcs(SettingsRpcs.merge(TelemetryRpcs));

export type TelemetryClient = RpcClient.RpcClient<
  RpcGroup.Rpcs<typeof TelemetryPageRpcs>,
  RpcClientError
>;

const decodeSetting = Schema.decodeUnknownEffect(ProductTelemetrySettings);

const encodeSetting = Schema.encodeEffect(ProductTelemetrySettings);

const sameSetting = Schema.toEquivalence(ProductTelemetrySettings);

/** The setting as this Host's Daemon holds it; an older Daemon answers NotFound. */
export const readSetting = (client: TelemetryClient) =>
  client["settings.get"]({ key: PRODUCT_TELEMETRY_SETTING_KEY, scope: "host" }).pipe(
    Effect.flatMap((entry) => decodeSetting(entry.value))
  );

/** Writes the whole value; the Daemon validates it and answers with what it kept. */
export const writeSetting = (client: TelemetryClient, value: ProductTelemetrySettings) =>
  encodeSetting(value).pipe(
    Effect.flatMap((json) =>
      client["settings.set"]({ key: PRODUCT_TELEMETRY_SETTING_KEY, scope: "host", value: json })
    ),
    Effect.flatMap((entry) => decodeSetting(entry.value))
  );

/** Runs `use` on one Host's live client; rejects when it isn't connected (`HostConnection.run`). */
export type HostRun = <A, E>(call: (client: TelemetryClient) => Effect.Effect<A, E>) => Promise<A>;

export interface SettingHost {
  readonly hostId: string;
  readonly run: HostRun;
}

/** Writes `value` to every Host given; one that fails gets it on its next connection. */
export const writeEverywhere = async (
  hosts: ReadonlyArray<SettingHost>,
  value: ProductTelemetrySettings
): Promise<void> => {
  await Promise.all(
    hosts.map((host) => host.run((client) => writeSetting(client, value)).catch(() => undefined))
  );
};

/**
 * The setting across the connected Hosts, as the first holds it. A choice made on this phone
 * reaches a Host that missed it only where it turns tiers off (`withoutMore`), never back on.
 */
export const settleSetting = async (
  hosts: ReadonlyArray<SettingHost>,
  chosen: ProductTelemetrySettings | null
): Promise<SettingAccess> => {
  const read = await Promise.all(
    hosts.map((host) =>
      host
        .run((client) => readSetting(client))
        .then(
          (value) => ({ host, value }),
          () => null
        )
    )
  );

  const held = read.flatMap((entry) => (entry === null ? [] : [entry]));
  const [first] = held;

  if (first === undefined) return { kind: "unavailable" };

  if (chosen === null) return { kind: "ready", value: first.value };

  await Promise.all(
    held.flatMap(({ host, value }) => {
      const target = withoutMore(value, chosen);

      return sameSetting(target, value) ? [] : [writeEverywhere([host], target)];
    })
  );

  return { kind: "ready", value: withoutMore(first.value, chosen) };
};

const UNSUPPORTED = ["TelemetryNotImplemented", "Unsupported"] as const;

/** The failure's tag, whether the Host answered it as an error or the transport as a defect. */
const Tagged = Schema.Struct({ _tag: Schema.String });

const failureTag = (cause: Cause.Cause<unknown>): string | null =>
  Option.match(Schema.decodeUnknownOption(Tagged)(Cause.squash(cause)), {
    onNone: () => null,
    onSome: (failure) => failure._tag,
  });

const isUnsupported = (tag: string | null) => UNSUPPORTED.some((known) => known === tag);

/** One Host's status; an older Daemon, or one still on the stub handlers, is "unsupported". */
export const readHostTelemetry = (client: TelemetryClient): Effect.Effect<HostTelemetry> =>
  client["telemetry.status"]({}).pipe(
    Effect.map((status): HostTelemetry => ({ kind: "status", status })),
    Effect.catchCause((cause) =>
      Effect.succeed<HostTelemetry>(
        isUnsupported(failureTag(cause)) ? { kind: "unsupported" } : { kind: "failed" }
      )
    )
  );

/** The last report; "elsewhere" when the Host keeps it to Clients on that Host (NotGranted). */
export type LastReportResult =
  | {
      readonly kind: "report";
      readonly hour: string;
      readonly report: TelemetryLastReport["report"];
    }
  | { readonly kind: "none" }
  | { readonly kind: "elsewhere" }
  | { readonly kind: "failed" };

export const readLastReport = (client: TelemetryClient): Effect.Effect<LastReportResult> =>
  client["telemetry.lastReport"]({}).pipe(
    Effect.map((last): LastReportResult =>
      last === null ? { kind: "none" } : { kind: "report", hour: last.hour, report: last.report }
    ),
    Effect.catchCause((cause) => {
      const tag = failureTag(cause);

      return Effect.succeed<LastReportResult>(
        tag === "NotGranted" || isUnsupported(tag) ? { kind: "elsewhere" } : { kind: "failed" }
      );
    })
  );
