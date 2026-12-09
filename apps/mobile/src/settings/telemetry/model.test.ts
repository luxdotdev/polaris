import { describe, expect, test } from "bun:test";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  type TelemetryStatus,
  Timestamp,
} from "@polaris/protocol";
import {
  hostLine,
  hostOverridden,
  NOTICE_COPY,
  noticeShows,
  sendingSummary,
  type SettingAccess,
  settingLine,
  turnedOff,
  withTier,
} from "./model.ts";

const ready = (value = DEFAULT_PRODUCT_TELEMETRY_SETTINGS): SettingAccess => ({
  kind: "ready",
  value,
  hostId: "h-1",
});

const at = Timestamp.make("2026-12-09T14:05:00.000Z");

const status = (fields: Partial<TelemetryStatus>): TelemetryStatus => ({
  state: "sending",
  reason: null,
  tiers: { usageMetrics: true, crashReports: true, cpuProfiles: false },
  lockedOff: false,
  lastReportHour: null,
  queuedReports: 0,
  ...fields,
});

describe("the notice", () => {
  test("matches DESIGN.md § Product telemetry T2 word for word", () => {
    expect(NOTICE_COPY).toEqual({
      title: "Help make Polaris better with anonymous usage metrics",
      caption:
        "Counts and timings each hour, never your code or prompts. Nothing is sent until you dismiss this.",
      whatsSent: "What's sent",
      turnOff: "Turn off",
      dismiss: "Dismiss",
    });
  });

  test.each<[string, SettingAccess, boolean]>([
    ["held on defaults", ready(), true],
    ["dismissed", ready({ ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, noticeDismissedAt: at }), false],
    ["every tier off", ready(turnedOff(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, at)), false],
    [
      "every tier off before any dismissal",
      ready({
        ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
        usageMetrics: false,
        crashReports: false,
      }),
      false,
    ],
    ["the setting still loading", { kind: "loading" }, false],
    ["no Desktop App to hold the setting", { kind: "unavailable" }, false],
  ])("%s: shows %#", (_, access, shows) => {
    expect(noticeShows(access)).toBe(shows);
  });

  test("Turn off is an explicit choice and also dismisses the notice", () => {
    expect(turnedOff(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, at)).toEqual({
      usageMetrics: false,
      crashReports: false,
      cpuProfiles: false,
      explicit: true,
      noticeDismissedAt: at,
    });
  });
});

test("a flipped switch marks the choice explicit and leaves the other tiers", () => {
  expect(withTier(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, "crashReports", false)).toEqual({
    ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
    crashReports: false,
    explicit: true,
  });
});

describe("a Host's line", () => {
  test.each<[string, Partial<TelemetryStatus>, string]>([
    [
      "sending",
      { lastReportHour: Timestamp.make("2026-12-09T14:00:00.000Z") },
      "Sending · last report 14:00",
    ],
    ["sending, nothing yet", {}, "Sending · no report yet"],
    [
      "sending with a queue",
      { lastReportHour: Timestamp.make("2026-12-09T13:00:00.000Z"), queuedReports: 2 },
      "Sending · last report 13:00 · 2 queued",
    ],
    [
      "DO_NOT_TRACK",
      { state: "off", reason: "do-not-track", lockedOff: true },
      "Off · DO_NOT_TRACK is set there",
    ],
    [
      "POLARIS_TELEMETRY=0",
      { state: "off", reason: "env-disabled", lockedOff: true },
      "Off · POLARIS_TELEMETRY=0 is set there",
    ],
    ["CI", { state: "off", reason: "ci", lockedOff: true }, "Off · running in CI"],
    [
      "a development build",
      { state: "off", reason: "development-build", lockedOff: true },
      "Off · development build",
    ],
    ["turned off", { state: "off", reason: "user-disabled" }, "Off"],
    [
      "held for the notice",
      { state: "held", reason: "notice-pending" },
      "Held until you dismiss the notice",
    ],
  ])("%s", (_, fields, line) => {
    expect(hostLine({ kind: "status", status: status(fields) }, "UTC")).toBe(line);
  });

  test.each([
    [{ kind: "loading" } as const, "Checking…"],
    [{ kind: "offline" } as const, "Offline"],
    [{ kind: "unsupported" } as const, "Needs a newer Polaris on this host"],
    [{ kind: "failed" } as const, "Couldn't read its status"],
  ])("%o", (host, line) => {
    expect(hostLine(host)).toBe(line);
  });

  test("only an environment override is drawn as overridden", () => {
    expect(
      hostOverridden({ kind: "status", status: status({ state: "off", lockedOff: true }) })
    ).toBe(true);
    expect(hostOverridden({ kind: "status", status: status({ state: "off" }) })).toBe(false);
  });
});

test("the summary counts the Hosts that answered", () => {
  expect(
    sendingSummary([
      { kind: "status", status: status({}) },
      { kind: "status", status: status({ state: "off", reason: "do-not-track" }) },
      { kind: "offline" },
    ])
  ).toBe("Sending from 1 of 2");
  expect(sendingSummary([{ kind: "offline" }])).toBeNull();
});

test.each<[string, SettingAccess, string]>([
  ["defaults", ready(), "Usage metrics, crash reports"],
  ["all off", ready(turnedOff(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, at)), "Off"],
  [
    "profiles only",
    ready({
      ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
      usageMetrics: false,
      crashReports: false,
      cpuProfiles: true,
    }),
    "CPU profiles",
  ],
  ["no Desktop App", { kind: "unavailable" }, "Set in Polaris on your computer"],
])("Settings' row line, %s", (_, access, line) => {
  expect(settingLine(access)).toBe(line);
});
