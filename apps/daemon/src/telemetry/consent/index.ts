import { PRODUCT_TELEMETRY_SETTING_KEY, ProductTelemetrySettings } from "@polaris/protocol";
import {
  resolveConsent,
  type ResolvedConsent,
  type TelemetryBuildContext,
  type TelemetryEnv,
} from "@polaris/telemetry/consent";
import { Schema } from "effect";
import { isCompiled, VERSION } from "../../service/platform.ts";
import { hostSettings, subscribeSettings } from "../../settings/index.ts";

export const daemonTelemetryBuild = (
  version = VERSION,
  compiled = isCompiled()
): TelemetryBuildContext => ({
  channel: /-nightly\.\d+$/.test(version) ? "nightly" : "stable",
  isDevelopment: !compiled || /-dev(?:\.|$)/.test(version),
});

export const telemetryTiersReduced = (before: ResolvedConsent, after: ResolvedConsent) =>
  (before.tiers.usageMetrics && !after.tiers.usageMetrics) ||
  (before.tiers.crashReports && !after.tiers.crashReports) ||
  (before.tiers.cpuProfiles && !after.tiers.cpuProfiles);

const decodeSetting = Schema.decodeUnknownSync(ProductTelemetrySettings);

export interface HostTelemetryConsent {
  readonly current: () => ResolvedConsent;
  readonly subscribe: (changed: (consent: ResolvedConsent) => void) => () => void;
}

export const hostTelemetryConsent = (
  path: string,
  env: TelemetryEnv,
  build: TelemetryBuildContext
): HostTelemetryConsent => {
  const locked = resolveConsent(null, env, build);

  const read = () => {
    if (locked.lockedOff) return locked;

    try {
      return resolveConsent(
        decodeSetting(hostSettings(path).get(PRODUCT_TELEMETRY_SETTING_KEY).value),
        env,
        build
      );
    } catch {
      // A setting we cannot read cannot release the notice hold.
      return resolveConsent(null, env, build);
    }
  };

  let current = read();

  return {
    current: () => current,
    subscribe: (changed) =>
      locked.lockedOff
        ? () => {}
        : subscribeSettings(path, (keys) => {
            if (!keys.includes(PRODUCT_TELEMETRY_SETTING_KEY)) return;
            current = read();
            changed(current);
          }),
  };
};
