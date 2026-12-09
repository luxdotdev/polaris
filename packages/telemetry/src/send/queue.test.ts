import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { TelemetryInstallationId } from "@polaris/protocol";
import { type AgentUsageEntry, HourlyTelemetryReport, toUtcHour } from "../schema.ts";
import { TELEMETRY_MAX_USAGE_ENTRIES } from "../constants.ts";
import { tempDir } from "./tempDir.testing.ts";
import { reportQueue } from "./queue.ts";

const base = Date.parse("2026-12-01T12:00:00Z");

const hourMs = 3_600_000;

const entry: AgentUsageEntry = {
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

const report = (at: number, usage: ReadonlyArray<AgentUsageEntry> = []) =>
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

test("a reopened queue expires Reports by hour without dropping newer ones", () => {
  const path = join(tempDir(), "reports.json");
  const queue = reportQueue(path);
  const aWeek = 7 * 24 * hourMs;
  queue.enqueue(report(base), base);
  const recent = report(base + hourMs);
  queue.enqueue(recent, base + hourMs);

  expect(reportQueue(path).read(base + aWeek).reports).toEqual([recent]);
  expect(reportQueue(path).read(base + aWeek + hourMs)).toMatchObject({ reports: [], last: null });
});

test("at 1 MiB the persisted queue drops the oldest Reports first even if enqueued late", () => {
  const path = join(tempDir(), "reports.json");
  const queue = reportQueue(path);
  const usage = Array.from({ length: TELEMETRY_MAX_USAGE_ENTRIES }, () => entry);
  const reports = Array.from({ length: 130 }, (_, i) => report(base + i * hourMs, usage));
  const now = base + reports.length * hourMs;

  for (const item of [...reports].reverse()) queue.enqueue(item, now);

  const saved = reportQueue(path).read(now).reports;
  expect(statSync(path).size).toBeLessThanOrEqual(1_048_576);
  expect(statSync(path).size).toBeGreaterThan(1_000_000);
  expect(saved.length).toBeLessThan(reports.length);
  expect(saved).toEqual(reports.slice(-saved.length));
});
