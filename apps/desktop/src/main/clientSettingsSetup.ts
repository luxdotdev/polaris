/** Electron wiring for the Client Settings relay, shared with the Settings handlers. */
import { broadcast } from "./appWindows.ts";
import { createClientSettingsBridge } from "./clientSettings.ts";
import { clientPreferenceApplier } from "./clientSettingsApply.ts";
import type { Settings } from "./settings.ts";
import { productTelemetryChanged } from "./telemetry/consent.ts";
import { DEFAULT_VIEWS } from "../shared/views.ts";

/** Settings → Product telemetry changed: every window hears it and pushes it to its Hosts. */
const publishProductTelemetry = (before: Settings, after: Settings) => {
  if (before.productTelemetry === after.productTelemetry || after.productTelemetry === undefined)
    return;
  productTelemetryChanged();
  broadcast({ kind: "product-telemetry", productTelemetry: after.productTelemetry });
};

/** What windows hear when the settings file changes outside the Client Settings relay. */
export const publishSettingsChanges = (before: Settings, after: Settings) => {
  publishClientPrediction(before, after);
  publishProductTelemetry(before, after);
};

const publishClientPrediction = (before: Settings, after: Settings) => {
  if (
    before.predictionEnabled === after.predictionEnabled &&
    before.predictionConfigured === after.predictionConfigured &&
    before.predictionClientEndpoints === after.predictionClientEndpoints
  )
    return;
  broadcast({
    kind: "client-prediction",
    enabled: after.predictionEnabled ?? false,
    configured: after.predictionConfigured ?? false,
    clientEndpoints: after.predictionClientEndpoints ?? [],
  });
};

type ApplyInput = Omit<Parameters<typeof clientPreferenceApplier>[0], "keybindings" | "views">;

export const desktopClientSettings = (get: () => Settings, input: ApplyInput) =>
  createClientSettingsBridge({
    get: (hostKey) => {
      const { prediction: preferences, ...rest } = get();
      const prediction = hostKey === undefined ? undefined : preferences?.[hostKey];

      if (prediction === undefined) return rest;

      return { ...rest, prediction };
    },
    apply: clientPreferenceApplier({
      ...input,
      keybindings: () => broadcast({ kind: "keybindings", keybindings: get().keybindings ?? {} }),
      views: () => broadcast({ kind: "views", views: get().views ?? DEFAULT_VIEWS }),
    }),
    publish: broadcast,
  });
