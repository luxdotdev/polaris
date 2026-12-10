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
import { FeatureCounter, OnboardingMilestone } from "@polaris/telemetry/schema";
import { Schema } from "effect";
import type { Plain } from "./api.ts";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1e6));

const Millis = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(3.6e6));

/** What the renderer measured since its last batch: sampled, sent at most once a minute. */
export const ClientTelemetryBatch = Schema.Struct({
  workspaceSwitchMs: Schema.Array(Millis).check(Schema.isMaxLength(1000)),
  /** Frames Chromium reported as long (long-animation-frame, 50 ms and over). */
  longFrames: Schema.Array(Millis).check(Schema.isMaxLength(5000)),
  longTasks: Count,
  features: Schema.Array(FeatureCounter).check(Schema.isMaxLength(64)),
  milestones: Schema.Array(OnboardingMilestone).check(Schema.isMaxLength(16)),
  hostCount: Count,
});

export type ClientTelemetryBatch = typeof ClientTelemetryBatch.Type;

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
  /** The Desktop App's own Reports (process kind `client`, ADR 0142), not any Host's. */
  "telemetry.client.status": Schema.Struct({}),
  "telemetry.client.lastReport": Schema.Struct({}),
  "telemetry.client.installationIds": Schema.Struct({}),
  "telemetry.client.resetInstallationIds": Schema.Struct({}),
  "telemetry.client.record": ClientTelemetryBatch,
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
  readonly "telemetry.client.status": TelemetryStatusView;
  readonly "telemetry.client.lastReport": TelemetryLastReportView | null;
  readonly "telemetry.client.installationIds": TelemetryInstallationIdsView;
  readonly "telemetry.client.resetInstallationIds": TelemetryInstallationIdsView;
  readonly "telemetry.client.record": null;
};
