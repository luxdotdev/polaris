import { describe, expect, test } from "bun:test";
import {
  channelDefaults,
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  resolveConsent,
  type ProductTelemetrySettings,
} from "./consent.ts";

const dismissed: ProductTelemetrySettings = {
  ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  noticeDismissedAt: "2026-12-09T10:00:00Z",
};

describe("channelDefaults", () => {
  test("Stable enables metrics + crash reports and leaves CPU profiles off", () => {
    expect(channelDefaults("stable")).toEqual({
      usageMetrics: true,
      crashReports: true,
      cpuProfiles: false,
    });
  });

  test("Nightly enables all three tiers", () => {
    expect(channelDefaults("nightly")).toEqual({
      usageMetrics: true,
      crashReports: true,
      cpuProfiles: true,
    });
  });
});

describe("resolveConsent", () => {
  test("holds reports locally until the notice is dismissed", () => {
    const result = resolveConsent(
      DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
      {},
      { channel: "stable", isDevelopment: false }
    );

    expect(result).toEqual({
      state: "held",
      reason: "notice-pending",
      collect: true,
      send: false,
      tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
      lockedOff: false,
    });
  });

  test("sends once notice is dismissed and switches defaults with channel when not explicit", () => {
    const stable = resolveConsent(dismissed, {}, { channel: "stable", isDevelopment: false });
    const nightly = resolveConsent(dismissed, {}, { channel: "nightly", isDevelopment: false });

    expect(stable).toEqual({
      state: "sending",
      reason: null,
      collect: true,
      send: true,
      tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
      lockedOff: false,
    });
    expect(nightly.tiers).toEqual({ usageMetrics: true, crashReports: true, cpuProfiles: true });
  });

  test("explicit user choices stick across Stable and Nightly switches", () => {
    const optedOutProfilesOnNightly: ProductTelemetrySettings = {
      usageMetrics: true,
      crashReports: false,
      cpuProfiles: false,
      explicit: true,
      noticeDismissedAt: "2026-12-09T10:00:00Z",
    };

    expect(
      resolveConsent(optedOutProfilesOnNightly, {}, { channel: "nightly", isDevelopment: false })
        .tiers
    ).toEqual({ usageMetrics: true, crashReports: false, cpuProfiles: false });

    const optedInProfilesOnStable: ProductTelemetrySettings = {
      usageMetrics: true,
      crashReports: true,
      cpuProfiles: true,
      explicit: true,
      noticeDismissedAt: "2026-12-09T10:00:00Z",
    };

    expect(
      resolveConsent(optedInProfilesOnStable, {}, { channel: "stable", isDevelopment: false }).tiers
    ).toEqual({ usageMetrics: true, crashReports: true, cpuProfiles: true });
  });

  test("turning off all tiers explicitly disables collection even before notice dismissal", () => {
    const allOff: ProductTelemetrySettings = {
      usageMetrics: false,
      crashReports: false,
      cpuProfiles: false,
      explicit: true,
      noticeDismissedAt: null,
    };

    expect(resolveConsent(allOff, {}, { channel: "nightly", isDevelopment: false })).toEqual({
      state: "off",
      reason: "user-disabled",
      collect: false,
      send: false,
      tiers: { usageMetrics: false, crashReports: false, cpuProfiles: false },
      lockedOff: false,
    });
  });

  test.each([
    ["DO_NOT_TRACK=1", { DO_NOT_TRACK: "1" }, false, "do-not-track"],
    ["DO_NOT_TRACK=true", { DO_NOT_TRACK: "true" }, false, "do-not-track"],
    ["POLARIS_TELEMETRY=0", { POLARIS_TELEMETRY: "0" }, false, "env-disabled"],
    ["POLARIS_TELEMETRY=false", { POLARIS_TELEMETRY: "false" }, false, "env-disabled"],
    ["POLARIS_TELEMETRY=no", { POLARIS_TELEMETRY: " No " }, false, "env-disabled"],
    ["CI=true", { CI: "true" }, false, "ci"],
    ["CI=1", { CI: "1" }, false, "ci"],
    ["development build", {}, true, "development-build"],
  ] as const)(
    "%s always overrides explicit user opt-in and forces telemetry off",
    (_label, env, isDevelopment, expectedReason) => {
      const explicitOn: ProductTelemetrySettings = {
        usageMetrics: true,
        crashReports: true,
        cpuProfiles: true,
        explicit: true,
        noticeDismissedAt: "2026-12-09T10:00:00Z",
      };

      const result = resolveConsent(explicitOn, env, { channel: "nightly", isDevelopment });

      expect(result).toEqual({
        state: "off",
        reason: expectedReason,
        collect: false,
        send: false,
        tiers: { usageMetrics: false, crashReports: false, cpuProfiles: false },
        lockedOff: true,
      });
    }
  );

  test("falsy DO_NOT_TRACK=0, CI=false and POLARIS_TELEMETRY=1 do not disable telemetry", () => {
    const result = resolveConsent(
      dismissed,
      { DO_NOT_TRACK: "0", CI: "false", POLARIS_TELEMETRY: "1" },
      { channel: "stable", isDevelopment: false }
    );

    expect(result.state).toBe("sending");
    expect(result.send).toBe(true);
    expect(result.lockedOff).toBe(false);
  });
});
