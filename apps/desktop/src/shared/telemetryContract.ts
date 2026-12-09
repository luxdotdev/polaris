/**
 * Product Telemetry over IPC (ENG-1384, ADR 0142): each method forwards the Daemon RPC of the
 * same name on one Host (capability `product-telemetry`).
 */
import {
  ProductTelemetrySettings,
  type TelemetryInstallationIds,
  type TelemetryLastReport,
  type TelemetryStatus,
} from "@polaris/protocol";
import { Schema } from "effect";
import type { Plain } from "./api.ts";

const OnHost = Schema.Struct({ hostKey: Schema.String.check(Schema.isMinLength(1)) });

export const TelemetryRequestInputs = {
  "telemetry.status": OnHost,
  "telemetry.lastReport": OnHost,
  "telemetry.installationIds": OnHost,
  "telemetry.resetInstallationIds": OnHost,
  /** The Host's `productTelemetry` setting (Daemon settings registry, scope host). */
  "telemetry.hostSetting": OnHost,
  "telemetry.setHostSetting": Schema.Struct({
    hostKey: OnHost.fields.hostKey,
    value: ProductTelemetrySettings,
  }),
} as const;

export type TelemetryStatusView = Plain<TelemetryStatus>;

export type TelemetryLastReportView = Plain<TelemetryLastReport>;

export type TelemetryInstallationIdsView = Plain<TelemetryInstallationIds>;

export type TelemetryRequestOutputs = {
  readonly "telemetry.status": TelemetryStatusView;
  readonly "telemetry.lastReport": TelemetryLastReportView | null;
  readonly "telemetry.installationIds": TelemetryInstallationIdsView;
  readonly "telemetry.resetInstallationIds": TelemetryInstallationIdsView;
  /** The stored value as JSON; the renderer compares it with the user's choice. */
  readonly "telemetry.hostSetting": typeof Schema.Json.Type;
  readonly "telemetry.setHostSetting": null;
};
