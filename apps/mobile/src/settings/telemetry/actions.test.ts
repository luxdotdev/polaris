import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  type ProductTelemetrySettings,
  type TelemetryStatus,
  Timestamp,
} from "@polaris/protocol";
import { applyAction, effectiveTiers, type HostConsent, mixedLine, tierState } from "./actions.ts";

const at = Timestamp.make("2026-12-09T14:05:00.000Z");

/** A Nightly Host on defaults: the setting holds Stable's values, the Host sends profiles. */
const nightlyStatus: TelemetryStatus = {
  state: "held",
  reason: "notice-pending",
  tiers: { usageMetrics: true, crashReports: true, cpuProfiles: true },
  lockedOff: false,
  lastReportHour: null,
  queuedReports: 0,
};

const hostOf = (
  setting: ProductTelemetrySettings,
  status: TelemetryStatus | null
): HostConsent => ({
  hostId: "nightly",
  setting,
  tiers: effectiveTiers(setting, status),
});

const nightly = hostOf(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, nightlyStatus);

describe("a non-explicit Nightly Host with CPU profiles on", () => {
  test("shows profiles on, as it applies them", () => {
    expect(tierState([nightly], "cpuProfiles")).toBe("on");
  });

  test("turning off usage metrics keeps its profiles on and makes the choice explicit", () => {
    expect(applyAction(nightly, { kind: "tier", tier: "usageMetrics", on: false })).toEqual({
      usageMetrics: false,
      crashReports: true,
      cpuProfiles: true,
      explicit: true,
      noticeDismissedAt: null,
    });
  });

  test("dismissing the notice changes only when it was dismissed, so it stays non-explicit", () => {
    expect(applyAction(nightly, { kind: "dismiss", at })).toEqual({
      ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
      noticeDismissedAt: at,
    });
  });

  test("an environment override can't say its Channel, so the setting stands", () => {
    const locked = { ...nightlyStatus, state: "off" as const, lockedOff: true };

    expect(effectiveTiers(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, locked).cpuProfiles).toBe(false);
  });
});

describe("one action against a Host's own value", () => {
  const off = hostOf(
    {
      usageMetrics: false,
      crashReports: false,
      cpuProfiles: false,
      explicit: true,
      noticeDismissedAt: null,
    },
    null
  );

  test("dismissing leaves an explicit opt-out off", () => {
    expect(applyAction(off, { kind: "dismiss", at })).toEqual({
      ...off.setting,
      noticeDismissedAt: at,
    });
  });

  test("a switch sets just its tier there", () => {
    expect(applyAction(off, { kind: "tier", tier: "crashReports", on: true })).toEqual({
      ...off.setting,
      crashReports: true,
    });
  });

  test("an action that changes nothing writes nothing", () => {
    expect(applyAction(off, { kind: "off", tiers: ["usageMetrics"] })).toBeNull();
  });
});

test("Hosts that disagree on a tier read as mixed, with how many have it on", () => {
  const hosts = [nightly, hostOf(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, null)];

  expect(tierState(hosts, "cpuProfiles")).toBe("mixed");
  expect(mixedLine(hosts, "cpuProfiles")).toBe("On for 1 of 2 hosts");
  expect(tierState(hosts, "usageMetrics")).toBe("on");
});
