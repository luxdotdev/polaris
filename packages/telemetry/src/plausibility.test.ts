import { describe, expect, test } from "bun:test";
import { TelemetryInstallationId } from "@polaris/protocol";
import { emptyHistogram, HISTOGRAM_SPECS } from "./histograms.ts";
import { checkPlausible, PLAUSIBILITY_BOUNDS } from "./plausibility.ts";
import type { HourlyTelemetryReport } from "./schema.ts";

const NOW = Date.parse("2026-12-09T12:00:00Z");

const INSTALL_ID = TelemetryInstallationId.make("b".repeat(32));

const validReport = (): HourlyTelemetryReport => ({
  schemaVersion: 1,
  kind: "hourly",
  installationId: INSTALL_ID,
  processKind: "daemon",
  channel: "stable",
  appVersion: "0.14.0",
  hour: "2026-12-09T11:00:00Z",
  origin: "live",
  environment: {
    os: "darwin",
    arch: "arm64",
    performanceClass: "high",
    harnesses: [{ harness: "claude", version: "2.1.283" }],
  },
  histograms: {},
  usage: [
    {
      harness: "claude",
      model: "claude-opus-5-5",
      sessionStart: "interactive",
      turns: 5,
      inputTokens: 10_000,
      outputTokens: 2_500,
      cacheReadTokens: 50_000,
      cacheWriteTokens: 2_000,
      generationMs: 30_000,
    },
  ],
  features: [{ feature: "review", count: 3 }],
  onboarding: ["first-session"],
  errors: [{ tag: "rpc-timeout", count: 1 }],
});

describe("checkPlausible", () => {
  test("accepts a realistic live hourly report within window", () => {
    expect(checkPlausible(validReport(), { now: NOW })).toEqual({ ok: true, violations: [] });
  });

  test("rejects reports from the future and stale live reports, while allowing historical seeds", () => {
    const future = checkPlausible({ ...validReport(), hour: "2026-12-09T16:00:00Z" }, { now: NOW });

    expect(future.ok).toBe(false);
    expect(future.violations.map((v) => v.code)).toContain("hour-in-future");

    const staleLive = checkPlausible(
      { ...validReport(), hour: "2026-11-20T10:00:00Z", origin: "live" },
      { now: NOW }
    );

    expect(staleLive.ok).toBe(false);
    expect(staleLive.violations.map((v) => v.code)).toContain("hour-too-old");

    const validSeed = checkPlausible(
      { ...validReport(), hour: "2026-11-20T10:00:00Z", origin: "seed" },
      { now: NOW }
    );

    expect(validSeed.ok).toBe(true);
  });

  test("rejects tokens with zero turns and duplicate dimension keys", () => {
    const base = validReport();

    const zeroTurnTokens = checkPlausible(
      {
        ...base,
        usage: [
          {
            harness: "claude",
            model: "claude-opus-5-5",
            sessionStart: "interactive",
            turns: 0,
            inputTokens: 100,
            outputTokens: 50,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            generationMs: 0,
          },
        ],
      },
      { now: NOW }
    );

    expect(zeroTurnTokens.ok).toBe(false);
    expect(zeroTurnTokens.violations.map((v) => v.code)).toContain("tokens-without-turns");

    const dupUsage = checkPlausible(
      {
        ...base,
        usage: [...base.usage, ...base.usage],
      },
      { now: NOW }
    );

    expect(dupUsage.ok).toBe(false);
    expect(dupUsage.violations.map((v) => v.code)).toContain("duplicate-key");
  });

  test("rejects implausible turn, token, histogram and counter volumes", () => {
    const base = validReport();

    const tooManyTurns = checkPlausible(
      {
        ...base,
        usage: [
          {
            ...base.usage[0]!,
            turns: PLAUSIBILITY_BOUNDS.maxTurnsPerHour + 1,
            outputTokens: PLAUSIBILITY_BOUNDS.maxOutputTokensPerHour + 1,
          },
        ],
      },
      { now: NOW }
    );

    expect(tooManyTurns.ok).toBe(false);
    expect(tooManyTurns.violations.map((v) => v.code)).toContain("turns-exceeded");
    expect(tooManyTurns.violations.map((v) => v.code)).toContain("tokens-exceeded");

    const hugeHist = emptyHistogram(HISTOGRAM_SPECS.workspaceSwitchMs.bounds);

    const overHist = checkPlausible(
      {
        ...base,
        histograms: {
          workspaceSwitchMs: {
            counts: [
              HISTOGRAM_SPECS.workspaceSwitchMs.maxSamplesPerHour + 1,
              ...hugeHist.counts.slice(1),
            ],
          },
        },
      },
      { now: NOW }
    );

    expect(overHist.ok).toBe(false);
    expect(overHist.violations.map((v) => v.code)).toContain("histogram-samples-exceeded");
  });
});
