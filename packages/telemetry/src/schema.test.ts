import { describe, expect, test } from "bun:test";
import {
  CATALOGUE_MODELS,
  HARNESS_CATALOGUE,
  MODEL_CATALOGUE,
  TelemetryInstallationId,
} from "@polaris/protocol";
import { Predicate, Schema, type SchemaAST } from "effect";
import { TELEMETRY_INGEST_URL, TELEMETRY_PROFILE_UPLOAD_PATH } from "./constants.ts";
import {
  bucketIndex,
  emptyHistogram,
  HISTOGRAM_SPECS,
  histogramQuantile,
  mergeHistograms,
  recordHistogramSample,
} from "./histograms.ts";
import { formatMetricsMarkdown, metricsTable, NEVER_COLLECTED } from "./metricsTable.ts";
import {
  isKnownTelemetryModel,
  normalizeTelemetryHarness,
  normalizeTelemetryModel,
  TELEMETRY_HARNESSES,
  TELEMETRY_MODEL_CATALOGUE,
  TELEMETRY_MODELS,
  TelemetryModel,
} from "./models.ts";
import {
  decodeTelemetryReport,
  decodeTelemetryReportJson,
  TelemetryReport,
  toUtcHour,
  type HeartbeatTelemetryReport,
  type HourlyTelemetryReport,
} from "./schema.ts";

const INSTALL_ID = TelemetryInstallationId.make("a".repeat(64));

const sampleHourly = (): HourlyTelemetryReport => ({
  schemaVersion: 1,
  kind: "hourly",
  installationId: INSTALL_ID,
  processKind: "daemon",
  channel: "stable",
  appVersion: "0.14.0",
  hour: "2026-12-09T10:00:00Z",
  origin: "live",
  environment: {
    os: "darwin",
    arch: "arm64",
    performanceClass: "high",
    harnesses: [
      { harness: "claude", version: "2.1.283" },
      { harness: "cursor", version: "2026.12.01" },
    ],
  },
  histograms: {
    ttftMs: recordHistogramSample(
      emptyHistogram(HISTOGRAM_SPECS.ttftMs.bounds),
      HISTOGRAM_SPECS.ttftMs.bounds,
      420
    ),
    tokensPerSec: recordHistogramSample(
      emptyHistogram(HISTOGRAM_SPECS.tokensPerSec.bounds),
      HISTOGRAM_SPECS.tokensPerSec.bounds,
      85
    ),
  },
  usage: [
    {
      harness: "claude",
      model: "claude-opus-5-5",
      sessionStart: "interactive",
      turns: 4,
      inputTokens: 12_000,
      outputTokens: 3_400,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 4_000,
      generationMs: 42_000,
    },
  ],
  features: [{ feature: "orchestrator", count: 5 }],
  onboarding: ["first-turn-completed"],
  errors: [{ tag: "harness-timeout", count: 1 }],
});

describe("constants and catalogues", () => {
  test("exports canonical ingest and profile upload paths", () => {
    expect(TELEMETRY_INGEST_URL).toBe("https://polaris.lux.dev/api/telemetry/v1/reports");
    expect(TELEMETRY_PROFILE_UPLOAD_PATH).toBe("/api/telemetry/v1/profiles");
  });

  test("covers every Harness in HARNESS_CATALOGUE and folds unknown Harnesses to custom", () => {
    for (const entry of HARNESS_CATALOGUE) {
      expect(TELEMETRY_HARNESSES).toContain(entry.kind);
      expect(normalizeTelemetryHarness(entry.kind)).toBe(entry.kind);
    }

    expect(normalizeTelemetryHarness("internal-agent-cli")).toBe("custom");
    expect(normalizeTelemetryHarness(null)).toBe("custom");
  });

  test("derives TelemetryModel literals from shared MODEL_CATALOGUE plus custom", () => {
    expect(TELEMETRY_MODEL_CATALOGUE).toEqual(CATALOGUE_MODELS);
    expect(TELEMETRY_MODELS).toEqual([...CATALOGUE_MODELS, "custom"]);

    const decodeModel = Schema.decodeUnknownSync(TelemetryModel);

    for (const models of Object.values(MODEL_CATALOGUE)) {
      for (const id of models) {
        expect(isKnownTelemetryModel(id)).toBe(true);
        expect(decodeModel(id)).toBe(id);
        expect(normalizeTelemetryModel(id)).toBe(id);
      }
    }

    expect(isKnownTelemetryModel("custom")).toBe(false);
    expect(isKnownTelemetryModel("gemini-4-neon-medium")).toBe(false);
    expect(decodeModel("custom")).toBe("custom");
    expect(() => decodeModel("gemini-4-neon-medium")).toThrow();
    expect(() => decodeModel("my-private-fine-tune-v3")).toThrow();
  });

  test.each([
    ["claude-opus-5-5", "claude-opus-5-5"],
    ["claude-opus-5-5[1m]", "claude-opus-5-5"],
    ["anthropic/claude-opus-5-5[1m]", "claude-opus-5-5"],
    ["Anthropic/Claude-Opus-5-5[1M]", "claude-opus-5-5"],
    ["openrouter/anthropic/claude-opus-5-5", "claude-opus-5-5"],
    ["google-vertex-anthropic/claude-opus-5-5@20261001", "claude-opus-5-5"],
    ["anthropic/claude-opus-4-8@default", "claude-opus-4-8"],
    ["claude-opus-4-6-20260205", "claude-opus-4-6"],
    ["anthropic/claude-opus-4-6-20260205[1m]", "claude-opus-4-6"],
    ["claude-opus-5.5", "claude-opus-5-5"],
    ["claude-opus-5.5-high", "claude-opus-5-5"],
    ["claude-sonnet-4-6[thinking=true,context=200k,effort=medium]", "claude-sonnet-4-6"],
    ["openai/gpt-6.2-sol", "gpt-6.2-sol"],
    ["gpt-5.4-2026-03-01", "gpt-5.4"],
    ["gpt-5.1-codex-max", "gpt-5.1-codex-max"],
    ["daybreak-blue", "gpt-daybreak-blue-latest"],
    ["daybreak-red-latest", "gpt-daybreak-red-latest"],
    ["gemini-4-neon-low", "gemini-4-neon"],
    ["gemini-4-neon-medium", "gemini-4-neon"],
    ["gemini-4-neon-high", "gemini-4-neon"],
    ["gemini-4-neon-xhigh", "gemini-4-neon"],
    ["GEMINI-4-NEON-MEDIUM", "gemini-4-neon"],
    ["openrouter/google/gemini-4-neon-medium", "gemini-4-neon"],
    ["gemini-4-carbon-high", "gemini-4-carbon"],
    ["gemini-4-hydrogen-medium", "gemini-4-hydrogen"],
    ["gemini-pro-orchestrator-neon", "gemini-pro-orchestrator-neon"],
    ["composer-2.5[fast=true]", "composer-2.5"],
    ["auto-smart[optimize_for=balanced]", "auto-smart"],
    ["claude-opus-5-5-fast", "claude-opus-5-5"],
    ["claude-opus-5-5[1m]-fast", "claude-opus-5-5"],
    ["gpt-6.2-sol-fast", "gpt-6.2-sol"],
    ["gemini-4-neon-high-fast", "gemini-4-neon"],
    ["my-private-fine-tune-v3", "custom"],
    ["corp/secret-internal-model", "custom"],
    ["my-private-model-fast", "custom"],
    ["", "custom"],
    ["   ", "custom"],
    [null, "custom"],
    [undefined, "custom"],
  ] as const)("normalizeTelemetryModel(%j) → %j", (input, expected) => {
    expect(normalizeTelemetryModel(input)).toBe(expected);
  });
});

describe("fixed-bucket histograms", () => {
  test("maps values to exact inclusive upper bounds and overflow bucket", () => {
    const bounds = [10, 50, 100];

    expect(bucketIndex(bounds, 0)).toBe(0);
    expect(bucketIndex(bounds, 10)).toBe(0);
    expect(bucketIndex(bounds, 10.01)).toBe(1);
    expect(bucketIndex(bounds, 50)).toBe(1);
    expect(bucketIndex(bounds, 100)).toBe(2);
    expect(bucketIndex(bounds, 100.1)).toBe(3);
    expect(bucketIndex(bounds, Number.POSITIVE_INFINITY)).toBe(3);
    expect(bucketIndex(bounds, -1)).toBeNull();
    expect(bucketIndex(bounds, Number.NaN)).toBeNull();
  });

  test("merges histograms and interpolates quantiles", () => {
    const bounds = [10, 20, 40];
    let a = emptyHistogram(bounds);
    let b = emptyHistogram(bounds);

    a = recordHistogramSample(a, bounds, 5);
    a = recordHistogramSample(a, bounds, 15);
    b = recordHistogramSample(b, bounds, 18);
    b = recordHistogramSample(b, bounds, 30);

    const merged = mergeHistograms(a, b);

    expect(merged.counts).toEqual([1, 2, 1, 0]);
    expect(histogramQuantile(merged, bounds, 0.5)).toBe(15);
    expect(histogramQuantile(emptyHistogram(bounds), bounds, 0.5)).toBeNull();
  });

  test("schema rejects histograms with wrong bucket length or negative counts", () => {
    const base = sampleHourly();

    expect(() =>
      decodeTelemetryReport({
        ...base,
        histograms: { ttftMs: { counts: [1, 2, 3] } },
      })
    ).toThrow();

    expect(() =>
      decodeTelemetryReport({
        ...base,
        histograms: {
          ttftMs: { counts: [-1, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
        },
      })
    ).toThrow();
  });
});

describe("TelemetryReport schema", () => {
  test("contains zero unconstrained free-string fields in its Effect Schema AST", () => {
    const unconstrainedStrings: Array<string> = [];

    const hasPatternCheck = (ast: SchemaAST.String): boolean => {
      const checks = ast.checks ?? [];

      return checks.some((check) => {
        const repr = check.annotations?.representation;

        return Predicate.isObject(repr) && "id" in repr && repr.id === "effect/schema/isPattern";
      });
    };

    const visit = (ast: SchemaAST.AST, path: string) => {
      if (Predicate.isTagged(ast, "String")) {
        if (!hasPatternCheck(ast)) unconstrainedStrings.push(path);

        return;
      }

      if (Predicate.isTagged(ast, "Objects")) {
        for (const prop of ast.propertySignatures) {
          visit(prop.type, `${path}.${String(prop.name)}`);
        }

        return;
      }

      if (Predicate.isTagged(ast, "Arrays")) {
        for (const elem of ast.elements) visit(elem, `${path}[]`);

        for (const rest of ast.rest) visit(rest, `${path}[]`);

        return;
      }

      if (Predicate.isTagged(ast, "Union")) {
        ast.types.forEach((member, index) => visit(member, `${path}|${index}`));

        return;
      }

      if (Predicate.isTagged(ast, "Suspend")) {
        visit(ast.thunk(), path);
      }
    };

    visit(TelemetryReport.ast, "TelemetryReport");
    expect(unconstrainedStrings).toEqual([]);
  });

  test("round-trips hourly and heartbeat reports and rejects excess properties", () => {
    const hourly = sampleHourly();
    const roundTripped = decodeTelemetryReportJson(JSON.stringify(hourly));

    expect(roundTripped).toEqual(hourly);

    const heartbeat: HeartbeatTelemetryReport = {
      schemaVersion: 1,
      kind: "heartbeat",
      installationId: INSTALL_ID,
      processKind: "daemon",
      channel: "nightly",
      appVersion: "0.15.0-nightly.20261209",
      hour: toUtcHour(Date.parse("2026-12-09T14:37:12Z")),
      origin: "live",
      environment: {
        os: "linux",
        arch: "arm64",
        performanceClass: "low",
        harnesses: [],
      },
      idleWakeups: 2,
    };

    expect(heartbeat.hour).toBe("2026-12-09T14:00:00Z");
    expect(decodeTelemetryReportJson(JSON.stringify(heartbeat))).toEqual(heartbeat);

    // Unknown/undeclared fields must be rejected strictly
    expect(() =>
      decodeTelemetryReport({ ...hourly, prompt: "should never be accepted" })
    ).toThrow();

    // Non-hour-aligned or impossible dates must be rejected
    expect(() => decodeTelemetryReport({ ...hourly, hour: "2026-12-09T10:30:00Z" })).toThrow();
    expect(() => decodeTelemetryReport({ ...hourly, hour: "2026-02-31T10:00:00Z" })).toThrow();

    // Heartbeat cannot be emitted by a Client
    expect(() => decodeTelemetryReport({ ...heartbeat, processKind: "client" })).toThrow();
  });
});

describe("metricsTable", () => {
  test("generates every metric row directly from the schema with buckets and tiers", () => {
    const rows = metricsTable();
    const names = rows.map((row) => row.name);

    expect(names).toContain("installationId");
    expect(names).toContain("environment.performanceClass");
    expect(names).toContain("histograms.ttftMs");
    expect(names).toContain("histograms.frameBudgetMs");
    expect(names).toContain("usage[].outputTokens");
    expect(names).toContain("errors[].tag");
    expect(names).toContain("cpuProfileId");

    const ttft = rows.find((row) => row.name === "histograms.ttftMs");

    expect(ttft?.buckets).toEqual(HISTOGRAM_SPECS.ttftMs.bounds);
    expect(ttft?.tier).toBe("usageMetrics");

    const profile = rows.find((row) => row.name === "cpuProfileId");

    expect(profile?.tier).toBe("cpuProfiles");

    const markdown = formatMetricsMarkdown(rows);

    expect(markdown).toContain("| Metric | Type | Tier | Description |");
    expect(markdown).toContain("`histograms.workspaceSwitchMs`");
    expect(NEVER_COLLECTED.length).toBeGreaterThanOrEqual(6);
  });
});
