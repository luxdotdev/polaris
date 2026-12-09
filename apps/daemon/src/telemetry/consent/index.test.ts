import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  PRODUCT_TELEMETRY_SETTING_KEY,
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
} from "@polaris/protocol";
import type { TelemetryEnv } from "@polaris/telemetry/consent";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { hostSettings } from "../../settings/index.ts";
import { daemonTelemetryBuild, hostTelemetryConsent } from "./index.ts";

const releasedAt = "2026-12-01T12:00:00Z";

const cases: ReadonlyArray<[string, TelemetryEnv, string, boolean]> = [
  ["do-not-track", { DO_NOT_TRACK: "1" }, "0.14.0", true],
  ["env-disabled", { POLARIS_TELEMETRY: "0" }, "0.14.0", true],
  ["ci", { CI: "true" }, "0.14.0", true],
  ["development-build", {}, "0.14.0-dev.1.deadbeef", true],
  ["development-build", {}, "0.14.0", false],
];

test.each(cases)(
  "a Host override always wins: %s (%j, %s, compiled=%p)",
  (reason, env, version, compiled) => {
    const path = join(tempDir(), "host-settings.json");
    const store = hostSettings(path);
    store.set(PRODUCT_TELEMETRY_SETTING_KEY, {
      ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
      noticeDismissedAt: releasedAt,
    });
    const consent = hostTelemetryConsent(path, env, daemonTelemetryBuild(version, compiled));

    expect(consent.current()).toMatchObject({
      state: "off",
      reason,
      send: false,
      collect: false,
      lockedOff: true,
    });
  }
);

test("a Host's saved notice dismissal releases it without changing another Host", () => {
  const first = join(tempDir(), "host-settings.json");
  const second = join(tempDir(), "host-settings.json");
  const build = daemonTelemetryBuild("0.14.1-nightly.20261209", true);
  const consent = hostTelemetryConsent(first, {}, build);
  const otherHost = hostTelemetryConsent(second, {}, build);
  const states: Array<string> = [];
  const stop = consent.subscribe((next) => states.push(next.state));

  try {
    expect(consent.current()).toMatchObject({
      state: "held",
      reason: "notice-pending",
      tiers: { cpuProfiles: true },
    });
    hostSettings(first).set(PRODUCT_TELEMETRY_SETTING_KEY, {
      ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
      noticeDismissedAt: releasedAt,
    });
    expect(states).toEqual(["sending"]);
    expect(otherHost.current().send).toBe(false);
    expect(hostTelemetryConsent(first, {}, build).current().send).toBe(true);
  } finally {
    stop();
  }
});
