import { TelemetryInstallationId } from "@polaris/protocol";
import { type AgentUsageEntry, HourlyTelemetryReport, toUtcHour } from "../schema.ts";

export const base = Date.parse("2026-12-01T12:00:00Z");

export const hourMs = 3_600_000;

export const entry: AgentUsageEntry = {
  harness: "codex",
  model: "custom",
  sessionStart: "interactive",
  turns: 4,
  inputTokens: 2414,
  outputTokens: 1824,
  cacheReadTokens: 84,
  cacheWriteTokens: 418,
  generationMs: 3267,
};

export const report = (at: number, usage: ReadonlyArray<AgentUsageEntry> = []) =>
  HourlyTelemetryReport.make({
    installationId: TelemetryInstallationId.make("87546d5b1d67ea523a2562f05ba67311"),
    schemaVersion: 1,
    appVersion: "0.14.0",
    channel: "stable",
    kind: "hourly",
    processKind: "daemon",
    origin: "live",
    hour: toUtcHour(at),
    environment: { arch: "arm64", os: "darwin", performanceClass: "high", harnesses: [] },
    histograms: {},
    errors: [],
    features: [],
    onboarding: [],
    usage,
  });
