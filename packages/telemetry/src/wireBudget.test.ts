import { expect, test } from "bun:test";
import { TELEMETRY_MAX_REPORT_BYTES } from "./constants.ts";
import { HISTOGRAM_SPECS, type HistogramSpec } from "./histograms.ts";
import { TELEMETRY_HARNESSES, TELEMETRY_MODELS } from "./models.ts";
import {
  decodeSignedTelemetryEnvelope,
  decodeTelemetryReport,
  ERROR_TAGS,
  FEATURE_KEYS,
  ONBOARDING_MILESTONES,
  SESSION_START_KINDS,
} from "./schema.ts";

const max = Number.MAX_SAFE_INTEGER;

const longest = <T extends string>(values: ReadonlyArray<T>): T =>
  values.reduce((left, right) => (right.length > left.length ? right : left));

const fill = <T>(length: number, value: T): ReadonlyArray<T> => Array.from({ length }, () => value);

const histogram = (spec: HistogramSpec) => ({ counts: fill(spec.bounds.length + 1, max) });

const harness = longest(TELEMETRY_HARNESSES.filter((kind) => kind !== "custom"));

const usage = {
  harness,
  model: longest(TELEMETRY_MODELS),
  sessionStart: longest(SESSION_START_KINDS),
  turns: max,
  inputTokens: max,
  outputTokens: max,
  cacheReadTokens: max,
  cacheWriteTokens: max,
  generationMs: max,
  ttftMs: histogram(HISTOGRAM_SPECS.ttftMs),
  tokensPerSec: histogram(HISTOGRAM_SPECS.tokensPerSec),
  turnDurationMs: histogram(HISTOGRAM_SPECS.turnDurationMs),
};

const installationId = "a".repeat(32);

const report = {
  schemaVersion: 1,
  kind: "hourly",
  installationId,
  processKind: "daemon",
  channel: "nightly",
  appVersion: `${"9".repeat(43)}.9.9-nightly.20261209`,
  hour: "2026-12-09T10:00:00Z",
  origin: "live",
  environment: {
    os: "windows",
    arch: "arm64",
    performanceClass: "high",
    harnesses: fill(16, { harness, version: "9999.9999.9999-preview.99999999" }),
    hostCountBucket: "4-7",
    thirdPartyExtensionCount: max,
  },
  histograms: Object.fromEntries(
    Object.entries(HISTOGRAM_SPECS).map(([key, spec]) => [key, histogram(spec)])
  ),
  usage: fill(56, usage),
  features: fill(FEATURE_KEYS.length, { feature: longest(FEATURE_KEYS), count: max }),
  onboarding: fill(ONBOARDING_MILESTONES.length, longest(ONBOARDING_MILESTONES)),
  errors: fill(ERROR_TAGS.length, { tag: longest(ERROR_TAGS), count: max }),
  idleWakeups: max,
  storeSizeMb: max,
  droppedFrames: max,
  longTasks: max,
  cpuProfileId: "a".repeat(64),
};

// Use the largest v1 JSON representations, without requiring cryptographic validity.
const envelope = {
  identity: {
    installationId,
    publicKeys: { ed25519: "A".repeat(43), mlDsa44: "A".repeat(1750) },
    pow: { nonce: max, difficultyBits: 17 },
  },
  signatures: { ed25519: "A".repeat(86), mlDsa44: "A".repeat(3227) },
  report,
};

test("the largest hourly Report and its wire envelope fit the ingest byte cap", () => {
  const decoded = decodeSignedTelemetryEnvelope(envelope);

  // Measured: 58,147 bytes for the compact Report, 63,464 with the envelope.
  expect(Buffer.byteLength(JSON.stringify(decoded))).toBeLessThanOrEqual(
    TELEMETRY_MAX_REPORT_BYTES
  );
  expect(() => decodeTelemetryReport({ ...report, usage: [...report.usage, usage] })).toThrow();
});

test("wire keys and signatures cannot exceed the v1 algorithm lengths", () => {
  const { identity, signatures } = envelope;

  for (const key of ["ed25519", "mlDsa44"] as const) {
    expect(() =>
      decodeSignedTelemetryEnvelope({
        ...envelope,
        identity: {
          ...identity,
          publicKeys: { ...identity.publicKeys, [key]: `${identity.publicKeys[key]}A` },
        },
      })
    ).toThrow();
    expect(() =>
      decodeSignedTelemetryEnvelope({
        ...envelope,
        signatures: { ...signatures, [key]: `${signatures[key]}A` },
      })
    ).toThrow();
  }
});
