/**
 * The Product telemetry Client Setting and per-Host status, from the phone. The setting is the
 * Desktop App's (`productTelemetry`); a Host relays it with `settings.get/set { scope: "client" }`.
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
import type { HostTelemetry } from "./model.ts";

/** The RPCs this page calls, behind the user gate as on `DaemonRpcs`; a `DaemonClient` is one. */
export const TelemetryPageRpcs = gateUserRpcs(SettingsRpcs.merge(TelemetryRpcs));

export type TelemetryClient = RpcClient.RpcClient<
  RpcGroup.Rpcs<typeof TelemetryPageRpcs>,
  RpcClientError
>;

const decodeSetting = Schema.decodeUnknownEffect(ProductTelemetrySettings);

const encodeSetting = Schema.encodeEffect(ProductTelemetrySettings);

/** The setting as the Desktop App on this Host holds it; fails without one connected. */
export const readSetting = (client: TelemetryClient) =>
  client["settings.get"]({ key: PRODUCT_TELEMETRY_SETTING_KEY, scope: "client" }).pipe(
    Effect.flatMap((entry) => decodeSetting(entry.value))
  );

/** Writes the whole value; the Desktop App validates it and answers with what it kept. */
export const writeSetting = (client: TelemetryClient, value: ProductTelemetrySettings) =>
  encodeSetting(value).pipe(
    Effect.flatMap((json) =>
      client["settings.set"]({ key: PRODUCT_TELEMETRY_SETTING_KEY, scope: "client", value: json })
    ),
    Effect.flatMap((entry) => decodeSetting(entry.value))
  );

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
