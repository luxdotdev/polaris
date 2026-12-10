import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  resolveConsent,
  type TelemetryBuildContext,
  type TelemetryEnv,
  type TelemetryOffReason,
} from "@polaris/telemetry/consent";
import { Match } from "effect";
import { hostTelemetryConsent } from "../consent/index.ts";

export const defaultTelemetryEnv = (): TelemetryEnv => ({
  DO_NOT_TRACK: process.env.DO_NOT_TRACK,
  POLARIS_TELEMETRY: process.env.POLARIS_TELEMETRY,
  CI: process.env.CI,
});

export const blockedMessage = (reason: TelemetryOffReason): string =>
  Match.value(reason).pipe(
    Match.when("do-not-track", () => "Refused: DO_NOT_TRACK is set. Unset it to send telemetry."),
    Match.when(
      "env-disabled",
      () => "Refused: POLARIS_TELEMETRY disables telemetry. Unset it to send telemetry."
    ),
    Match.when("ci", () => "Refused: CI is set. Run outside CI to send telemetry."),
    Match.when(
      "development-build",
      () =>
        "Refused: development builds cannot send telemetry. Run seed with a Polaris release build."
    ),
    Match.when(
      "notice-pending",
      () =>
        "Refused: this host has not seen the telemetry notice. Open Settings → Product telemetry and leave Usage metrics on."
    ),
    Match.when(
      "user-disabled",
      () =>
        "Refused: Usage metrics is off on this host. Turn it on in Settings → Product telemetry."
    ),
    Match.exhaustive
  );

/** Local commands need no host consent or release build, but still honor environment opt-outs. */
export const localSeedBlock = (
  env: TelemetryEnv,
  build: TelemetryBuildContext
): TelemetryOffReason | null => {
  const { lockedOff, reason } = resolveConsent(null, env, build);

  return lockedOff && reason !== "development-build" ? reason : null;
};

export const uploadSeedBlock = (
  home: string,
  env: TelemetryEnv,
  build: TelemetryBuildContext
): TelemetryOffReason | null => {
  const path = join(home, "host-settings.json");

  // The settings store migrates on first read; missing settings cannot grant consent.
  const consent = existsSync(path)
    ? hostTelemetryConsent(path, env, build).current()
    : resolveConsent(null, env, build);

  if (!consent.send) return consent.reason ?? "notice-pending";

  return consent.tiers.usageMetrics ? null : "user-disabled";
};
