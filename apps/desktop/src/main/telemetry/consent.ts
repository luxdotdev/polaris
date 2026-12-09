/**
 * The Desktop App's own consent (ADR 0142): the user's choice in main's settings file, under the
 * environment and build overrides `resolveConsent` applies everywhere.
 */
import type { ProductTelemetrySettings } from "@polaris/protocol";
import {
  resolveConsent,
  type ResolvedConsent,
  type TelemetryBuildContext,
  type TelemetryEnv,
} from "@polaris/telemetry/consent";

export const clientTelemetryBuild = (
  version: string,
  packaged: boolean
): TelemetryBuildContext => ({
  channel: /-nightly\.\d+$/.test(version) ? "nightly" : "stable",
  isDevelopment: !packaged || /-dev(?:\.|$)/.test(version),
});

export const clientTelemetryEnv = (env: NodeJS.ProcessEnv): TelemetryEnv => ({
  CI: env.CI,
  DO_NOT_TRACK: env.DO_NOT_TRACK,
  POLARIS_TELEMETRY: env.POLARIS_TELEMETRY,
});

export const clientConsent = (
  settings: ProductTelemetrySettings | undefined,
  env: TelemetryEnv,
  build: TelemetryBuildContext
): ResolvedConsent => resolveConsent(settings ?? null, env, build);

const listeners = new Set<() => void>();

/** Main's settings file changed `productTelemetry` (`clientSettingsSetup.ts` calls this). */
export const productTelemetryChanged = () => {
  for (const listener of listeners) listener();
};

export const onProductTelemetryChange = (listener: () => void) => {
  listeners.add(listener);

  return () => void listeners.delete(listener);
};
