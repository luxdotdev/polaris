/**
 * Product Telemetry protocol contract (ADR 0142, ENG-1382): the Client Setting,
 * per-Host status, last report preview, Installation IDs, and RPC errors.
 */
import { Schema } from "effect";
import { Timestamp } from "./ids.ts";
import { setting } from "./settings.ts";

export const PRODUCT_TELEMETRY_CAPABILITY = "product-telemetry";

export const PRODUCT_TELEMETRY_SETTING_KEY = "productTelemetry";

/** Per-tier Product Telemetry consent toggles. */
export const TelemetryTiers = Schema.Struct({
  usageMetrics: Schema.Boolean,
  crashReports: Schema.Boolean,
  cpuProfiles: Schema.Boolean,
});

export type TelemetryTiers = typeof TelemetryTiers.Type;

/** Client Setting governing Product Telemetry across all of the user's Hosts. */
export const ProductTelemetrySettings = Schema.Struct({
  usageMetrics: Schema.Boolean,
  crashReports: Schema.Boolean,
  cpuProfiles: Schema.Boolean,
  /** True once the user explicitly changed a switch; choices then stick across Channels. */
  explicit: Schema.Boolean,
  /** UTC timestamp when the user dismissed the notice or opened Settings; null while held. */
  noticeDismissedAt: Schema.NullOr(Timestamp),
});

export type ProductTelemetrySettings = typeof ProductTelemetrySettings.Type;

export const DEFAULT_PRODUCT_TELEMETRY_SETTINGS: ProductTelemetrySettings = {
  usageMetrics: true,
  crashReports: true,
  cpuProfiles: false,
  explicit: false,
  noticeDismissedAt: null,
};

export const ProductTelemetrySetting = setting(ProductTelemetrySettings, {
  description:
    "Anonymous Product Telemetry consent per tier (Usage Metrics, crash reports, CPU Profiles), whether choices were set explicitly, and when the transcript notice was dismissed.",
  default: DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  userOnly: true,
});

/** How a Host's Product Telemetry stands right now. */
export const TelemetryStatusState = Schema.Literals(["sending", "held", "off"]);

export type TelemetryStatusState = typeof TelemetryStatusState.Type;

/** Why Product Telemetry on a Host is off or held; null when actively sending. */
export const TelemetryOffReason = Schema.Literals([
  "do-not-track",
  "env-disabled",
  "ci",
  "development-build",
  "user-disabled",
  "notice-pending",
]);

export type TelemetryOffReason = typeof TelemetryOffReason.Type;

/** Per-Host Product Telemetry status returned by `telemetry.status`. */
export const TelemetryStatus = Schema.Struct({
  state: TelemetryStatusState,
  reason: Schema.NullOr(TelemetryOffReason),
  tiers: TelemetryTiers,
  /** True when an environment variable or development build forces telemetry off on this Host. */
  lockedOff: Schema.Boolean,
  /** UTC hour of the last Telemetry Report sent by this Host's Daemon, or null if none yet. */
  lastReportHour: Schema.NullOr(Timestamp),
  /** Number of Reports currently queued locally on this Host. */
  queuedReports: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

export type TelemetryStatus = typeof TelemetryStatus.Type;

/** Last Telemetry Report produced by a Host, returned by `telemetry.lastReport`. */
export const TelemetryLastReport = Schema.Struct({
  /** UTC hour the Report covers. */
  hour: Timestamp,
  /** When the Report was sent, or null if still queued locally. */
  sentAt: Schema.NullOr(Timestamp),
  /** JSON body of the Telemetry Report. */
  report: Schema.Json,
});

export type TelemetryLastReport = typeof TelemetryLastReport.Type;

/** Truncated 128-bit SHA3-256 digest identifying one Client install or one Daemon. */
export const TelemetryInstallationId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/)).pipe(
  Schema.brand("TelemetryInstallationId")
);

export type TelemetryInstallationId = typeof TelemetryInstallationId.Type;

export const TelemetryProcessKind = Schema.Literals(["client", "daemon"]);

export type TelemetryProcessKind = typeof TelemetryProcessKind.Type;

export const TelemetryInstallationIdEntry = Schema.Struct({
  processKind: TelemetryProcessKind,
  installationId: TelemetryInstallationId,
  createdAt: Timestamp,
});

export type TelemetryInstallationIdEntry = typeof TelemetryInstallationIdEntry.Type;

export const TelemetryInstallationIds = Schema.Struct({
  ids: Schema.Array(TelemetryInstallationIdEntry),
});

export type TelemetryInstallationIds = typeof TelemetryInstallationIds.Type;

/** Returned by stub handlers before the Daemon telemetry service lands (D2). */
export class TelemetryNotImplemented extends Schema.TaggedError<TelemetryNotImplemented>()(
  "TelemetryNotImplemented",
  {
    rpc: Schema.String,
    message: Schema.String,
  }
) {}

export class TelemetryError extends Schema.TaggedError<TelemetryError>()("TelemetryError", {
  reason: Schema.Literals(["storage", "identity", "invalid-state"]),
  message: Schema.String,
}) {}
