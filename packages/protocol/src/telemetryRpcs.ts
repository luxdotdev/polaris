/**
 * Product Telemetry RPCs (ADR 0142, ENG-1382): per-Host status, last report preview,
 * and Installation ID inspection/reset. Capability `product-telemetry`.
 */
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { Unsupported } from "./errors.ts";
import {
  TelemetryError,
  TelemetryInstallationIds,
  TelemetryLastReport,
  TelemetryNotImplemented,
  TelemetryStatus,
} from "./telemetry.ts";

const Errors = Schema.Union([TelemetryError, TelemetryNotImplemented, Unsupported]);

export const TelemetryRpcs = RpcGroup.make(
  Rpc.make("telemetry.status", {
    payload: {},
    success: TelemetryStatus,
    error: Errors,
  }),
  Rpc.make("telemetry.lastReport", {
    payload: {},
    success: Schema.NullOr(TelemetryLastReport),
    error: Errors,
  }),
  Rpc.make("telemetry.installationIds", {
    payload: {},
    success: TelemetryInstallationIds,
    error: Errors,
  }),
  Rpc.make("telemetry.resetInstallationIds", {
    payload: {},
    success: TelemetryInstallationIds,
    error: Errors,
  })
);
