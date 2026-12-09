import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { decideDeviceAccess } from "./deviceGrants.ts";
import { accessFor } from "./grants.ts";
import { rpcAllowed } from "./rpcCapabilities.ts";
import { describeSetting } from "./settings.ts";
import { decideShareAccess } from "./shareGrants.ts";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  PRODUCT_TELEMETRY_CAPABILITY,
  PRODUCT_TELEMETRY_SETTING_KEY,
  ProductTelemetrySetting,
  TelemetryInstallationId,
  TelemetryInstallationIds,
  TelemetryLastReport,
  TelemetryStatus,
} from "./telemetry.ts";
import { TelemetryRpcs } from "./telemetryRpcs.ts";
import { decideUserAccess } from "./userAccess.ts";

const TELEMETRY_RPCS = [
  "telemetry.status",
  "telemetry.lastReport",
  "telemetry.installationIds",
  "telemetry.resetInstallationIds",
] as const;

describe("productTelemetry setting and RPCs", () => {
  test("productTelemetry setting describes cleanly as userOnly with Stable defaults", () => {
    const desc = describeSetting(PRODUCT_TELEMETRY_SETTING_KEY, ProductTelemetrySetting);

    expect(desc.key).toBe("productTelemetry");
    expect(desc.userOnly).toBe(true);
    expect(desc.default).toEqual(DEFAULT_PRODUCT_TELEMETRY_SETTINGS);
  });

  test.each([...TELEMETRY_RPCS])(
    "%s enforces client-only grant and product-telemetry capability",
    (rpc) => {
      expect(TelemetryRpcs.requests.has(rpc)).toBe(true);
      expect(accessFor(rpc, null).access).toBe("client");
      expect(
        decideShareAccess([], 0, rpc, null, { sessionId: null, constellationId: null })
      ).not.toBeNull();
      expect(rpcAllowed(rpc, ["settings"])).toBe(false);
      expect(rpcAllowed(rpc, [PRODUCT_TELEMETRY_CAPABILITY])).toBe(true);
    }
  );

  test("telemetry.status and lastReport are readable by Linked Devices; all telemetry RPCs require user access on Desktop", () => {
    expect(decideDeviceAccess("telemetry.status", null)).toBeNull();
    expect(decideDeviceAccess("telemetry.lastReport", null)).toBeNull();

    for (const rpc of TELEMETRY_RPCS) {
      expect(decideUserAccess(rpc, null, false)?.what).toBe(rpc);
      expect(decideUserAccess(rpc, null, true)).toBeNull();
    }

    for (const rpc of ["telemetry.installationIds", "telemetry.resetInstallationIds"] as const) {
      expect(decideDeviceAccess(rpc, null)?.what).toBe(rpc);
    }
  });

  test("TelemetryStatus, TelemetryLastReport and TelemetryInstallationIds round-trip", () => {
    const status = {
      state: "held" as const,
      reason: "notice-pending" as const,
      tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
      lockedOff: false,
      lastReportHour: null,
      queuedReports: 3,
    };

    expect(Schema.decodeUnknownSync(TelemetryStatus)(status)).toEqual(status);

    const lastReport = {
      hour: "2026-12-09T10:00:00Z",
      sentAt: "2026-12-09T11:00:05Z",
      report: { schemaVersion: 1, kind: "heartbeat" },
    };

    expect(Schema.decodeUnknownSync(TelemetryLastReport)(lastReport)).toEqual(lastReport);

    const idHex = "a".repeat(32);

    const ids = {
      ids: [
        {
          processKind: "daemon" as const,
          installationId: TelemetryInstallationId.make(idHex),
          createdAt: "2026-12-01T00:00:00Z",
        },
      ],
    };

    expect(Schema.decodeUnknownSync(TelemetryInstallationIds)(ids)).toEqual(ids);
    const decodeInstallationId = Schema.decodeUnknownSync(TelemetryInstallationId);

    expect(() => decodeInstallationId("not-a-sha3-hex")).toThrow();
    expect(() => decodeInstallationId("a".repeat(64))).toThrow();
  });
});
