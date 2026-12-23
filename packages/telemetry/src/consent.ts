/**
 * Product Telemetry consent model (ADR 0142, ENG-1382):
 * - Stable default: Usage Metrics + crash reports on, CPU Profiles off.
 * - Nightly default: all three tiers on.
 * - Explicit user choices stick across Channel switches.
 * - DO_NOT_TRACK, POLARIS_TELEMETRY=0, CI and development builds always win -> off.
 * - Reports queue locally (held) until the transcript notice is dismissed or Settings opened.
 */
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  type ProductTelemetrySettings,
  type TelemetryOffReason,
  type TelemetryStatusState,
  type TelemetryTiers,
} from "@polaris/protocol";
import { Match, Schema } from "effect";

export {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  ProductTelemetrySetting,
  ProductTelemetrySettings,
  TelemetryOffReason,
  TelemetryStatusState,
  TelemetryTiers,
} from "@polaris/protocol";

export const TELEMETRY_TIERS = ["usageMetrics", "crashReports", "cpuProfiles"] as const;

export const TelemetryTier = Schema.Literals(TELEMETRY_TIERS);

export type TelemetryTier = typeof TelemetryTier.Type;

export const TELEMETRY_CHANNELS = ["stable", "nightly"] as const;

export const TelemetryChannel = Schema.Literals(TELEMETRY_CHANNELS);

export type TelemetryChannel = typeof TelemetryChannel.Type;

export interface TelemetryEnv {
  readonly DO_NOT_TRACK?: string | undefined;
  readonly POLARIS_TELEMETRY?: string | undefined;
  readonly CI?: string | undefined;
}

export interface TelemetryBuildContext {
  readonly channel: TelemetryChannel;
  readonly isDevelopment: boolean;
}

export interface ResolvedConsent {
  readonly state: TelemetryStatusState;
  readonly reason: TelemetryOffReason | null;
  /** True when local rollup/queuing is active (`sending` or `held`); false when `off`. */
  readonly collect: boolean;
  /** True only when network upload is permitted (`state === "sending"`). */
  readonly send: boolean;
  /** Effective per-tier flags (all false when `state === "off"`). */
  readonly tiers: TelemetryTiers;
  /** True when env or build mode overrides user settings on this Host. */
  readonly lockedOff: boolean;
}

const ALL_OFF_TIERS: TelemetryTiers = {
  usageMetrics: false,
  crashReports: false,
  cpuProfiles: false,
};

/** Default tier consent for a Release Channel when the user has not made an explicit choice. */
export const channelDefaults = (channel: TelemetryChannel): TelemetryTiers =>
  Match.value(channel).pipe(
    Match.when("nightly", () => ({ usageMetrics: true, crashReports: true, cpuProfiles: true })),
    Match.when("stable", () => ({ usageMetrics: true, crashReports: true, cpuProfiles: false })),
    Match.exhaustive
  );

const isTruthyFlag = (value: string | undefined): boolean => {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();

  return normalized !== "" && normalized !== "0" && normalized !== "false" && normalized !== "no";
};

const isExplicitlyDisabledEnv = (value: string | undefined): boolean => {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();

  return (
    normalized === "0" || normalized === "false" || normalized === "off" || normalized === "no"
  );
};

const hardOverrideReason = (
  env: TelemetryEnv,
  build: TelemetryBuildContext
): TelemetryOffReason | null => {
  if (isTruthyFlag(env.DO_NOT_TRACK)) return "do-not-track";

  if (isExplicitlyDisabledEnv(env.POLARIS_TELEMETRY)) return "env-disabled";

  if (isTruthyFlag(env.CI)) return "ci";

  if (build.isDevelopment) return "development-build";

  return null;
};

const lockedOff = (reason: TelemetryOffReason): ResolvedConsent => ({
  state: "off",
  reason,
  collect: false,
  send: false,
  tiers: ALL_OFF_TIERS,
  lockedOff: true,
});

/**
 * Pure consent resolver: computes effective collection/sending state and per-tier flags.
 * `DO_NOT_TRACK`, `POLARIS_TELEMETRY=0`, `CI` and development builds always win -> off.
 */
export const resolveConsent = (
  settings: ProductTelemetrySettings | null | undefined,
  env: TelemetryEnv,
  build: TelemetryBuildContext
): ResolvedConsent => {
  const override = hardOverrideReason(env, build);

  if (override !== null) return lockedOff(override);

  const effective = settings ?? DEFAULT_PRODUCT_TELEMETRY_SETTINGS;

  const tiers: TelemetryTiers = effective.explicit
    ? {
        usageMetrics: effective.usageMetrics,
        crashReports: effective.crashReports,
        cpuProfiles: effective.cpuProfiles,
      }
    : channelDefaults(build.channel);

  const anyEnabled = tiers.usageMetrics || tiers.crashReports || tiers.cpuProfiles;

  if (!anyEnabled) {
    return {
      state: "off",
      reason: "user-disabled",
      collect: false,
      send: false,
      tiers: ALL_OFF_TIERS,
      lockedOff: false,
    };
  }

  if (effective.noticeDismissedAt === null) {
    return {
      state: "held",
      reason: "notice-pending",
      collect: true,
      send: false,
      tiers,
      lockedOff: false,
    };
  }

  return {
    state: "sending",
    reason: null,
    collect: true,
    send: true,
    tiers,
    lockedOff: false,
  };
};

/** The tiers on in both: what a Report collected under `a` may still hold once `b` applies. */
export const intersectTiers = (a: TelemetryTiers, b: TelemetryTiers): TelemetryTiers => ({
  usageMetrics: a.usageMetrics && b.usageMetrics,
  crashReports: a.crashReports && b.crashReports,
  cpuProfiles: a.cpuProfiles && b.cpuProfiles,
});

/** Whether any tier went from on to off: its queued data and an in-flight upload are dropped. */
export const telemetryTiersReduced = (before: ResolvedConsent, after: ResolvedConsent) =>
  (before.tiers.usageMetrics && !after.tiers.usageMetrics) ||
  (before.tiers.crashReports && !after.tiers.crashReports) ||
  (before.tiers.cpuProfiles && !after.tiers.cpuProfiles);
