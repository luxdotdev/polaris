/**
 * What one choice on the phone does to one Host's `productTelemetry` setting. Each action is applied
 * to that Host's latest value, never copied from another Host's (ADR 0142, ENG-1385).
 */
import type {
  ProductTelemetrySettings,
  TelemetryStatus,
  TelemetryTiers,
  Timestamp,
} from "@polaris/protocol";
import { Match } from "effect";

export type Tier = keyof TelemetryTiers;

export const ALL_TIERS: ReadonlyArray<Tier> = ["usageMetrics", "crashReports", "cpuProfiles"];

/** One Host's setting as read, with the tiers it actually applies. */
export interface HostConsent {
  readonly hostId: string;
  readonly setting: ProductTelemetrySettings;
  /** The tiers in effect: the setting once explicit, else the Host's Channel defaults. */
  readonly tiers: TelemetryTiers;
}

export type TelemetryAction =
  /** The notice dismissed, or this page opened: only `noticeDismissedAt`. */
  | { readonly kind: "dismiss"; readonly at: Timestamp }
  /** One switch flipped: that tier, and the choice becomes explicit. */
  | { readonly kind: "tier"; readonly tier: Tier; readonly on: boolean }
  /** Tiers turned off, as the phone's stored off choice is replayed to a Host. */
  | { readonly kind: "off"; readonly tiers: ReadonlyArray<Tier> }
  /** The notice's Turn off: every tier off, explicit, and the notice dismissed. */
  | { readonly kind: "turnOff"; readonly at: Timestamp };

const tiersOf = (value: TelemetryTiers): TelemetryTiers => ({
  usageMetrics: value.usageMetrics,
  crashReports: value.crashReports,
  cpuProfiles: value.cpuProfiles,
});

/**
 * The tiers a Host applies. A non-explicit setting holds Stable's values, so the Host's own status
 * says what its Channel sends; one locked off by its environment can't say, and keeps the setting.
 */
export const effectiveTiers = (
  setting: ProductTelemetrySettings,
  status: TelemetryStatus | null
): TelemetryTiers => {
  if (setting.explicit || status === null || status.lockedOff) return tiersOf(setting);

  return tiersOf(status.tiers);
};

/** The setting made explicit from what the Host applies, so a switch changes nothing else. */
const pinned = ({ setting, tiers }: HostConsent): ProductTelemetrySettings =>
  setting.explicit ? setting : { ...setting, ...tiers, explicit: true };

const withOff = (consent: HostConsent, tiers: ReadonlyArray<Tier>): ProductTelemetrySettings => {
  const next = { ...pinned(consent) };

  for (const tier of tiers) next[tier] = false;

  return next;
};

const same = (a: ProductTelemetrySettings, b: ProductTelemetrySettings) =>
  a.explicit === b.explicit &&
  a.noticeDismissedAt === b.noticeDismissedAt &&
  ALL_TIERS.every((tier) => a[tier] === b[tier]);

/** The value to write to this Host, or null when the action changes nothing there. */
export const applyAction = (
  consent: HostConsent,
  action: TelemetryAction
): ProductTelemetrySettings | null => {
  const { setting } = consent;

  const next = Match.value(action).pipe(
    Match.discriminatorsExhaustive("kind")({
      dismiss: ({ at }) =>
        setting.noticeDismissedAt === null ? { ...setting, noticeDismissedAt: at } : setting,
      tier: ({ tier, on }) => ({ ...pinned(consent), [tier]: on }),
      off: ({ tiers }) =>
        tiers.some((tier) => consent.tiers[tier]) ? withOff(consent, tiers) : setting,
      turnOff: ({ at }) => ({
        ...withOff(consent, ALL_TIERS),
        noticeDismissedAt: setting.noticeDismissedAt ?? at,
      }),
    })
  );

  return same(next, setting) ? null : next;
};

/** What a Host applies once `value` is written: explicit now, or still its Channel's. */
export const afterWrite = (consent: HostConsent, value: ProductTelemetrySettings): HostConsent => ({
  hostId: consent.hostId,
  setting: value,
  tiers: value.explicit ? tiersOf(value) : consent.tiers,
});

export type TierState = "on" | "off" | "mixed";

/** A tier across the Hosts: on or off everywhere, or mixed where they disagree. */
export const tierState = (hosts: ReadonlyArray<HostConsent>, tier: Tier): TierState => {
  const on = hosts.filter((host) => host.tiers[tier]).length;

  if (on === 0) return "off";

  return on === hosts.length ? "on" : "mixed";
};

/** "On for 1 of 3 hosts", under a mixed switch. */
export const mixedLine = (hosts: ReadonlyArray<HostConsent>, tier: Tier): string =>
  `On for ${hosts.filter((host) => host.tiers[tier]).length} of ${hosts.length} hosts`;
