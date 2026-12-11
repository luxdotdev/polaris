/**
 * How the Desktop App changes a Host's Product telemetry (ADR 0142). A user action applies just
 * itself to the Host's latest value; reconciling on connect only ever lowers or releases.
 */
import type { ProductTelemetrySettings, TelemetryTiers } from "@polaris/protocol";
import type { TelemetryStatusView } from "../../../../shared/telemetryContract.ts";
import { releaseHold, type TelemetryTier, turnOff } from "./model.ts";

/** One thing the user did: a switch, the notice's Dismiss (or opening the page), or Turn off. */
export type ConsentAction =
  | { readonly kind: "tier"; readonly tier: TelemetryTier; readonly on: boolean }
  | { readonly kind: "dismiss"; readonly at: string }
  | { readonly kind: "turn-off"; readonly at: string };

const TIERS: ReadonlyArray<TelemetryTier> = ["usageMetrics", "crashReports", "cpuProfiles"];

const storedTiers = (value: ProductTelemetrySettings): TelemetryTiers => ({
  usageMetrics: value.usageMetrics,
  crashReports: value.crashReports,
  cpuProfiles: value.cpuProfiles,
});

/**
 * The tiers as they apply on a Host: its choices once explicit, else what its Daemon reports
 * (its channel's defaults). An environment lock hides those, so the stored values stand in.
 */
export const hostTiers = (
  value: ProductTelemetrySettings,
  status: TelemetryStatusView | null
): TelemetryTiers =>
  value.explicit || status === null || status.lockedOff ? storedTiers(value) : status.tiers;

/** The action alone on top of `value`; `tiers` are the ones that apply there now. */
export const applyAction = (
  value: ProductTelemetrySettings,
  tiers: TelemetryTiers,
  action: ConsentAction
): ProductTelemetrySettings => {
  switch (action.kind) {
    case "tier":
      return { ...value, ...tiers, [action.tier]: action.on, explicit: true };
    case "dismiss":
      return releaseHold(value, action.at);
    case "turn-off":
      return turnOff(value, action.at);
  }
};

/**
 * What a Host should hold after it connects, or null to leave it. A Host with its own explicit
 * choice is never touched; otherwise this app's choice may only turn tiers off and release the hold.
 */
export const reconcile = (
  host: ProductTelemetrySettings,
  status: TelemetryStatusView | null,
  desktop: ProductTelemetrySettings
): ProductTelemetrySettings | null => {
  if (host.explicit) return null;

  // Tiers that can't be checked against the Host's own keep it held until a later connection.
  if (desktop.explicit && (status === null || status.lockedOff)) return null;
  let next = host;

  if (desktop.explicit && status !== null) {
    const there = hostTiers(host, status);

    const lowered: TelemetryTiers = {
      usageMetrics: there.usageMetrics && desktop.usageMetrics,
      crashReports: there.crashReports && desktop.crashReports,
      cpuProfiles: there.cpuProfiles && desktop.cpuProfiles,
    };

    if (TIERS.some((tier) => lowered[tier] !== there[tier]))
      next = { ...next, ...lowered, explicit: true };
  }

  if (desktop.noticeDismissedAt !== null && next.noticeDismissedAt === null)
    next = { ...next, noticeDismissedAt: desktop.noticeDismissedAt };

  return next === host ? null : next;
};

export const sameSettings = (a: ProductTelemetrySettings, b: ProductTelemetrySettings) =>
  a.usageMetrics === b.usageMetrics &&
  a.crashReports === b.crashReports &&
  a.cpuProfiles === b.cpuProfiles &&
  a.explicit === b.explicit &&
  a.noticeDismissedAt === b.noticeDismissedAt;
