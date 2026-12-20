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
  accessBlocked,
  settingLine,
} from "./model.ts";
import { applyAction, type HostConsent } from "./actions.ts";

const consent = (
  setting = DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  tiers: HostConsent["tiers"] = setting,
  hostId = "a"
): HostConsent => ({ hostId, setting, tiers: { ...tiersOf(tiers) } });

const tiersOf = ({ usageMetrics, crashReports, cpuProfiles }: HostConsent["tiers"]) => ({
  usageMetrics,
  crashReports,
  cpuProfiles,
});

const ready = (setting = DEFAULT_PRODUCT_TELEMETRY_SETTINGS): SettingAccess => ({
  kind: "ready",
  hosts: [consent(setting)],
});

const allOff = {
  ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  usageMetrics: false,
  crashReports: false,
  explicit: true,
};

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
    ["every tier off", ready({ ...allOff, noticeDismissedAt: at }), false],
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
    ["no Host connected", { kind: "no-host" }, false],
  ])("%s: shows %#", (_, access, shows) => {
    expect(noticeShows(access, "a")).toBe(shows);
  });

  test("shows only for the thread's own Host", () => {
    expect(noticeShows(ready(), "another")).toBe(false);
  });

  test("Turn off is an explicit choice and also dismisses the notice", () => {
    expect(applyAction(consent(), { kind: "turnOff", at })).toEqual({
      ...allOff,
      noticeDismissedAt: at,
    });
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
    [{ kind: "away", state: "reconnecting" } as const, "Reconnecting"],
    [{ kind: "away", state: "needs-attention" } as const, "Needs attention"],
    [{ kind: "away", state: "offline" } as const, "Offline"],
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
      { kind: "away", state: "reconnecting" },
    ])
  ).toBe("Sending from 1 of 2");
  expect(sendingSummary([{ kind: "away", state: "offline" }])).toBeNull();
});

test.each<[string, SettingAccess, string]>([
  ["defaults", ready(), "Usage metrics, crash reports"],
  ["all off", ready(allOff), "Off"],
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
  ["no Host connected", { kind: "no-host" }, "No host connected"],
  ["every Daemon too old", { kind: "too-old" }, "Needs a newer Polaris"],
  ["every read failed", { kind: "failed" }, "Couldn't read it"],
  [
    "Hosts that disagree",
    { kind: "ready", hosts: [consent(), consent(allOff, allOff, "b")] },
    "Differs by host",
  ],
])("Settings' row line, %s", (_, access, line) => {
  expect(settingLine(access)).toBe(line);
});

test("no Host, a Daemon too old and a failed read each say why, and none says Off", () => {
  const lines = (["no-host", "too-old", "failed"] as const).map((kind) => accessBlocked({ kind }));

  expect(lines).toEqual([
    "Connect one of your hosts to change these.",
    "Your connected hosts need a newer Polaris to change these.",
    "Couldn't read these from your hosts.",
  ]);
  expect(accessBlocked({ kind: "loading" })).toBeNull();
});
