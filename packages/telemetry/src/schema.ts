/**
 * TelemetryReport Effect Schema (ADR 0142, ENG-1382).
 * Zero free-string fields: every string is a closed literal enum, semver/date-version,
 * UTC hour timestamp, or fixed-format hex ID.
 */
import { TelemetryInstallationId, TelemetryProcessKind } from "@polaris/protocol";
import { Schema } from "effect";
import { TELEMETRY_MAX_USAGE_ENTRIES, TELEMETRY_SCHEMA_VERSION } from "./constants.ts";
import { TelemetryChannel, type TelemetryTier } from "./consent.ts";
import {
  CpuHistogram,
  EventLoopLagHistogram,
  FrameBudgetHistogram,
  HISTOGRAM_SPECS,
  MemoryHistogram,
  RelayRttHistogram,
  StartupHistogram,
  TokensPerSecHistogram,
  TtftHistogram,
  TurnDurationHistogram,
  WorkspaceSwitchHistogram,
} from "./histograms.ts";
import { InstallationIdentityPublic, ReportSignatures } from "./identity/wire.ts";
import { OutgoingModel, TelemetryHarness, TelemetryModel } from "./models.ts";
import { PerformanceClass } from "./performanceClass.ts";

export const ProcessKind = TelemetryProcessKind;

export type ProcessKind = TelemetryProcessKind;

/** Metadata attached to schema fields so `metricsTable()` generates docs directly from the schema. */
export interface MetricMetadata {
  readonly description: string;
  readonly tier: TelemetryTier;
  readonly unit?: string;
  readonly format?: string;
  readonly buckets?: ReadonlyArray<number>;
}

type MetricAnnotations = {
  description: string;
  telemetryTier: TelemetryTier;
  telemetryUnit?: string;
  telemetryFormat?: string;
  telemetryBuckets?: ReadonlyArray<number>;
};

export const metricField = <S extends Schema.Top>(
  schema: S,
  metadata: MetricMetadata
): S["Rebuild"] => {
  const annotations: MetricAnnotations = {
    description: metadata.description,
    telemetryTier: metadata.tier,
  };

  if (metadata.unit !== undefined) annotations.telemetryUnit = metadata.unit;

  if (metadata.format !== undefined) annotations.telemetryFormat = metadata.format;

  if (metadata.buckets !== undefined) annotations.telemetryBuckets = metadata.buckets;

  return schema.annotate(annotations);
};

export const NonNegInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)
);

/** Stable and Nightly Polaris release versions, as written by tooling/release/metadata.py. */
export const AppVersion = Schema.String.check(
  Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-nightly\.20\d{2}[01]\d[0-3]\d)?$/),
  Schema.isMaxLength(64)
);

export type AppVersion = typeof AppVersion.Type;

/** Semver or date-version for third-party Harnesses (e.g. `2.1.283`, `2026.12.01`). */
export const HarnessVersion = Schema.String.check(
  Schema.isPattern(
    /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc|preview|nightly|canary)(?:\.\d{1,8})?)?$/
  )
);

export type HarnessVersion = typeof HarnessVersion.Type;

const UTC_HOUR_PATTERN =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):00:00Z$/;

const isValidUtcHour = (value: string): boolean => {
  if (!UTC_HOUR_PATTERN.test(value)) return false;
  const parsed = Date.parse(value);

  if (Number.isNaN(parsed)) return false;

  return new Date(parsed).toISOString() === value.replace("Z", ".000Z");
};

/** UTC hour-aligned ISO-8601 timestamp (`YYYY-MM-DDTHH:00:00Z`). */
export const UtcHour = Schema.String.check(
  Schema.isPattern(UTC_HOUR_PATTERN),
  Schema.makeFilter(isValidUtcHour)
);

export type UtcHour = typeof UtcHour.Type;

/** Truncates a millisecond timestamp or Date to a valid `UtcHour` string. */
export const toUtcHour = (input: Date | number): UtcHour => {
  const ms = input instanceof Date ? input.getTime() : input;
  const date = new Date(ms);

  date.setUTCMinutes(0, 0, 0);

  return date.toISOString().replace(".000Z", "Z");
};

export const TELEMETRY_ORIGINS = ["live", "seed"] as const;

export const TelemetryOrigin = Schema.Literals(TELEMETRY_ORIGINS);

export type TelemetryOrigin = typeof TelemetryOrigin.Type;

export const TELEMETRY_OSES = ["darwin", "linux", "windows", "ios", "android"] as const;

export const TelemetryOs = Schema.Literals(TELEMETRY_OSES);

export type TelemetryOs = typeof TelemetryOs.Type;

export const TELEMETRY_ARCHES = ["arm64", "x64"] as const;

export const TelemetryArch = Schema.Literals(TELEMETRY_ARCHES);

export type TelemetryArch = typeof TelemetryArch.Type;

export const HOST_COUNT_BUCKETS = ["1", "2-3", "4-7", "8+"] as const;

export const HostCountBucket = Schema.Literals(HOST_COUNT_BUCKETS);

export type HostCountBucket = typeof HostCountBucket.Type;

export const SESSION_START_KINDS = [
  "interactive",
  "constellation-worker",
  "reviewer",
  "loop-sweep",
  "remote-agent",
  "extension",
] as const;

export const SessionStartKind = Schema.Literals(SESSION_START_KINDS);

export type SessionStartKind = typeof SessionStartKind.Type;

export const FEATURE_KEYS = [
  "orchestrator",
  "review",
  "editor",
  "constellation",
  "constellation-loop",
  "data",
  "traces",
  "requests",
  "exposure",
  "vulnerabilities",
  "browser",
  "simulator",
  "computer-use",
  "visualizations",
  "shared-memory",
  "asides",
  "edit-prediction",
  "suggested-reply",
  "terminal",
  "remote-access",
  "linked-devices",
  "remote-agents",
  "shares",
  "voice",
  "extension-paired",
  "command-palette",
  "mission-control",
] as const;

export const FeatureKey = Schema.Literals(FEATURE_KEYS);

export type FeatureKey = typeof FeatureKey.Type;

export const ONBOARDING_MILESTONES = [
  "installed",
  "first-host",
  "first-workspace",
  "first-session",
  "first-turn-completed",
  "returned-second-day",
] as const;

export const OnboardingMilestone = Schema.Literals(ONBOARDING_MILESTONES);

export type OnboardingMilestone = typeof OnboardingMilestone.Type;

export const ERROR_TAGS = [
  "harness-spawn-failed",
  "harness-exited",
  "harness-timeout",
  "harness-rate-limited",
  "harness-auth-required",
  "harness-protocol-error",
  "rpc-timeout",
  "rpc-disconnected",
  "ssh-failed",
  "relay-disconnected",
  "store-error",
  "git-error",
  "lsp-error",
  "ipc-error",
  "telemetry-upload-failed",
  "crash-uncaught",
  "crash-unhandled-rejection",
  "crash-native-signal",
  "unknown",
] as const;

export const ErrorTag = Schema.Literals(ERROR_TAGS);

export type ErrorTag = typeof ErrorTag.Type;

/** Opaque hex identifier for an uploaded CPU Profile stored in R2 (30-day expiry). */
export const ProfileId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32,64}$/)).pipe(
  Schema.brand("ProfileId")
);

export type ProfileId = typeof ProfileId.Type;

export const HarnessVersionEntry = Schema.Struct({
  harness: metricField(TelemetryHarness, {
    description: "Harness kind from HARNESS_CATALOGUE, or custom.",
    tier: "usageMetrics",
  }),
  version: metricField(Schema.Union([HarnessVersion, Schema.Literal("")]), {
    description:
      "Installed Harness CLI version (semver or YYYY.MM.DD); blank for custom Harnesses.",
    tier: "usageMetrics",
    format: "semver / date-version",
  }),
}).check(
  Schema.makeFilter(({ harness, version }) =>
    (harness === "custom") === (version === "")
      ? undefined
      : { path: ["version"], issue: "Only custom Harnesses have a blank version" }
  )
);

export type HarnessVersionEntry = typeof HarnessVersionEntry.Type;

export const TelemetryEnvironment = Schema.Struct({
  os: metricField(TelemetryOs, {
    description: "Operating system family of the Host or Client.",
    tier: "usageMetrics",
  }),
  arch: metricField(TelemetryArch, {
    description: "CPU architecture of the Host or Client.",
    tier: "usageMetrics",
  }),
  performanceClass: metricField(PerformanceClass, {
    description: "Hardware Performance Class derived from CPU cores and RAM (low, mid, high).",
    tier: "usageMetrics",
  }),
  harnesses: metricField(Schema.Array(HarnessVersionEntry).check(Schema.isMaxLength(16)), {
    description: "Detected Harness versions installed on this Host.",
    tier: "usageMetrics",
  }),
  hostCountBucket: Schema.optionalKey(
    metricField(HostCountBucket, {
      description: "Bucketed count of Hosts connected to a Client (1, 2-3, 4-7, 8+).",
      tier: "usageMetrics",
    })
  ),
  thirdPartyExtensionCount: Schema.optionalKey(
    metricField(NonNegInt, {
      description: "Count of paired third-party Extensions (never their names).",
      tier: "usageMetrics",
    })
  ),
});

export type TelemetryEnvironment = typeof TelemetryEnvironment.Type;

export const TelemetryHistograms = Schema.Struct({
  ttftMs: Schema.optionalKey(
    metricField(TtftHistogram, {
      description: HISTOGRAM_SPECS.ttftMs.description,
      tier: HISTOGRAM_SPECS.ttftMs.tier,
      unit: HISTOGRAM_SPECS.ttftMs.unit,
      buckets: HISTOGRAM_SPECS.ttftMs.bounds,
    })
  ),
  tokensPerSec: Schema.optionalKey(
    metricField(TokensPerSecHistogram, {
      description: HISTOGRAM_SPECS.tokensPerSec.description,
      tier: HISTOGRAM_SPECS.tokensPerSec.tier,
      unit: HISTOGRAM_SPECS.tokensPerSec.unit,
      buckets: HISTOGRAM_SPECS.tokensPerSec.bounds,
    })
  ),
  turnDurationMs: Schema.optionalKey(
    metricField(TurnDurationHistogram, {
      description: HISTOGRAM_SPECS.turnDurationMs.description,
      tier: HISTOGRAM_SPECS.turnDurationMs.tier,
      unit: HISTOGRAM_SPECS.turnDurationMs.unit,
      buckets: HISTOGRAM_SPECS.turnDurationMs.bounds,
    })
  ),
  workspaceSwitchMs: Schema.optionalKey(
    metricField(WorkspaceSwitchHistogram, {
      description: HISTOGRAM_SPECS.workspaceSwitchMs.description,
      tier: HISTOGRAM_SPECS.workspaceSwitchMs.tier,
      unit: HISTOGRAM_SPECS.workspaceSwitchMs.unit,
      buckets: HISTOGRAM_SPECS.workspaceSwitchMs.bounds,
    })
  ),
  frameBudgetMs: Schema.optionalKey(
    metricField(FrameBudgetHistogram, {
      description: HISTOGRAM_SPECS.frameBudgetMs.description,
      tier: HISTOGRAM_SPECS.frameBudgetMs.tier,
      unit: HISTOGRAM_SPECS.frameBudgetMs.unit,
      buckets: HISTOGRAM_SPECS.frameBudgetMs.bounds,
    })
  ),
  memoryMb: Schema.optionalKey(
    metricField(MemoryHistogram, {
      description: HISTOGRAM_SPECS.memoryMb.description,
      tier: HISTOGRAM_SPECS.memoryMb.tier,
      unit: HISTOGRAM_SPECS.memoryMb.unit,
      buckets: HISTOGRAM_SPECS.memoryMb.bounds,
    })
  ),
  cpuPct: Schema.optionalKey(
    metricField(CpuHistogram, {
      description: HISTOGRAM_SPECS.cpuPct.description,
      tier: HISTOGRAM_SPECS.cpuPct.tier,
      unit: HISTOGRAM_SPECS.cpuPct.unit,
      buckets: HISTOGRAM_SPECS.cpuPct.bounds,
    })
  ),
  eventLoopLagMs: Schema.optionalKey(
    metricField(EventLoopLagHistogram, {
      description: HISTOGRAM_SPECS.eventLoopLagMs.description,
      tier: HISTOGRAM_SPECS.eventLoopLagMs.tier,
      unit: HISTOGRAM_SPECS.eventLoopLagMs.unit,
      buckets: HISTOGRAM_SPECS.eventLoopLagMs.bounds,
    })
  ),
  startupMs: Schema.optionalKey(
    metricField(StartupHistogram, {
      description: HISTOGRAM_SPECS.startupMs.description,
      tier: HISTOGRAM_SPECS.startupMs.tier,
      unit: HISTOGRAM_SPECS.startupMs.unit,
      buckets: HISTOGRAM_SPECS.startupMs.bounds,
    })
  ),
  relayRttMs: Schema.optionalKey(
    metricField(RelayRttHistogram, {
      description: HISTOGRAM_SPECS.relayRttMs.description,
      tier: HISTOGRAM_SPECS.relayRttMs.tier,
      unit: HISTOGRAM_SPECS.relayRttMs.unit,
      buckets: HISTOGRAM_SPECS.relayRttMs.bounds,
    })
  ),
});

export type TelemetryHistograms = typeof TelemetryHistograms.Type;

export const AgentUsageEntry = Schema.Struct({
  harness: metricField(TelemetryHarness, {
    description: "Harness that executed these Agent Session Turns.",
    tier: "usageMetrics",
  }),
  model: metricField(TelemetryModel, {
    description: "Canonical Model ID, or custom when outside the Polaris catalogue.",
    tier: "usageMetrics",
    format: "enum (a Model ID in the Polaris catalogue, or custom)",
  }),
  sessionStart: metricField(SessionStartKind, {
    description:
      "What started the Agent Session (interactive, worker, reviewer, sweep, remote, extension).",
    tier: "usageMetrics",
  }),
  turns: metricField(NonNegInt, {
    description: "Completed Agent Session Turns in this hour for this Harness, Model and Starter.",
    tier: "usageMetrics",
  }),
  inputTokens: metricField(NonNegInt, {
    description: "Non-cached input tokens consumed in this hour.",
    tier: "usageMetrics",
  }),
  outputTokens: metricField(NonNegInt, {
    description: "Output tokens (including reasoning) generated in this hour.",
    tier: "usageMetrics",
  }),
  cacheReadTokens: metricField(NonNegInt, {
    description: "Prompt-cache read tokens in this hour.",
    tier: "usageMetrics",
  }),
  cacheWriteTokens: metricField(NonNegInt, {
    description: "Prompt-cache write tokens in this hour.",
    tier: "usageMetrics",
  }),
  generationMs: metricField(NonNegInt, {
    description: "Total active generation time in milliseconds (excluding tool execution wait).",
    tier: "usageMetrics",
    unit: "ms",
  }),
  ttftMs: Schema.optionalKey(
    metricField(TtftHistogram, {
      description: "Per-Model time to first token histogram.",
      tier: "usageMetrics",
      unit: HISTOGRAM_SPECS.ttftMs.unit,
      buckets: HISTOGRAM_SPECS.ttftMs.bounds,
    })
  ),
  tokensPerSec: Schema.optionalKey(
    metricField(TokensPerSecHistogram, {
      description: "Per-Model output tokens per second histogram over generation time.",
      tier: "usageMetrics",
      unit: HISTOGRAM_SPECS.tokensPerSec.unit,
      buckets: HISTOGRAM_SPECS.tokensPerSec.bounds,
    })
  ),
  turnDurationMs: Schema.optionalKey(
    metricField(TurnDurationHistogram, {
      description: "Per-Model Turn duration histogram.",
      tier: "usageMetrics",
      unit: HISTOGRAM_SPECS.turnDurationMs.unit,
      buckets: HISTOGRAM_SPECS.turnDurationMs.bounds,
    })
  ),
});

export type AgentUsageEntry = typeof AgentUsageEntry.Type;

export const FeatureCounter = Schema.Struct({
  feature: metricField(FeatureKey, {
    description: "Polaris feature from the closed feature-adoption enum.",
    tier: "usageMetrics",
  }),
  count: metricField(NonNegInt, {
    description: "Number of times this feature was used during the hour.",
    tier: "usageMetrics",
  }),
});

export type FeatureCounter = typeof FeatureCounter.Type;

export const ErrorCounter = Schema.Struct({
  tag: metricField(ErrorTag, {
    description: "Closed error category tag (never a free-text error message).",
    tier: "crashReports",
  }),
  count: metricField(NonNegInt, {
    description: "Number of occurrences of this error tag during the hour.",
    tier: "crashReports",
  }),
});

export type ErrorCounter = typeof ErrorCounter.Type;

const ReportBaseFields = {
  schemaVersion: metricField(Schema.Literal(TELEMETRY_SCHEMA_VERSION), {
    description: "Telemetry Report schema version.",
    tier: "usageMetrics",
  }),
  installationId: metricField(TelemetryInstallationId, {
    description:
      "Random per-process Installation ID (truncated SHA3-256 of hybrid public keys), unlinked to any Account or Host name.",
    tier: "usageMetrics",
    format: "128-bit hex (32 chars)",
  }),
  channel: metricField(TelemetryChannel, {
    description: "Release Channel of the Polaris binary (stable or nightly).",
    tier: "usageMetrics",
  }),
  appVersion: metricField(AppVersion, {
    description: "Polaris release semver.",
    tier: "usageMetrics",
    format: "semver",
  }),
  hour: metricField(UtcHour, {
    description: "Start of the UTC hour this Report covers (YYYY-MM-DDTHH:00:00Z).",
    tier: "usageMetrics",
    format: "UTC hour (YYYY-MM-DDTHH:00:00Z)",
  }),
  origin: metricField(TelemetryOrigin, {
    description: "Whether the Report came from live telemetry or a one-time backfill seed.",
    tier: "usageMetrics",
  }),
  environment: TelemetryEnvironment,
};

/** Hourly Usage Metrics and Diagnostics rollup produced by an active Client or Daemon. */
export const HourlyTelemetryReport = Schema.Struct({
  ...ReportBaseFields,
  kind: metricField(Schema.Literal("hourly"), {
    description: "Hourly rollup report from an active Client or Daemon.",
    tier: "usageMetrics",
  }),
  processKind: metricField(TelemetryProcessKind, {
    description: "Process that produced the Report (client or daemon).",
    tier: "usageMetrics",
  }),
  histograms: TelemetryHistograms,
  usage: Schema.Array(AgentUsageEntry).check(Schema.isMaxLength(TELEMETRY_MAX_USAGE_ENTRIES)),
  features: Schema.Array(FeatureCounter).check(Schema.isMaxLength(FEATURE_KEYS.length)),
  onboarding: metricField(
    Schema.Array(OnboardingMilestone).check(Schema.isMaxLength(ONBOARDING_MILESTONES.length)),
    {
      description: "Onboarding funnel milestones reached during this hour.",
      tier: "usageMetrics",
    }
  ),
  errors: Schema.Array(ErrorCounter).check(Schema.isMaxLength(ERROR_TAGS.length)),
  idleWakeups: Schema.optionalKey(
    metricField(NonNegInt, {
      description: "Daemon timer or watcher wakeups during idle intervals.",
      tier: "usageMetrics",
    })
  ),
  storeSizeMb: Schema.optionalKey(
    metricField(NonNegInt, {
      description: "Rounded event store size on disk in megabytes.",
      tier: "usageMetrics",
      unit: "MB",
    })
  ),
  droppedFrames: Schema.optionalKey(
    metricField(NonNegInt, {
      description: "Count of missed Client render frames during the hour.",
      tier: "usageMetrics",
    })
  ),
  longTasks: Schema.optionalKey(
    metricField(NonNegInt, {
      description: "Count of Client main-thread long tasks (> 50 ms) during the hour.",
      tier: "usageMetrics",
    })
  ),
  cpuProfileId: Schema.optionalKey(
    metricField(ProfileId, {
      description:
        "Pointer to an opt-in CPU Profile uploaded to R2 on a performance budget breach (30-day expiry).",
      tier: "cpuProfiles",
      format: "hex id (32-64 chars)",
    })
  ),
});

export type HourlyTelemetryReport = typeof HourlyTelemetryReport.Type;

/** Daily heartbeat sent by an idle Daemon (at most one per day, no Usage or feature rollups). */
export const HeartbeatTelemetryReport = Schema.Struct({
  ...ReportBaseFields,
  kind: metricField(Schema.Literal("heartbeat"), {
    description: "Daily heartbeat report sent by an idle Daemon.",
    tier: "usageMetrics",
  }),
  processKind: metricField(Schema.Literal("daemon"), {
    description: "Heartbeats are emitted only by idle Daemons.",
    tier: "usageMetrics",
  }),
  idleWakeups: Schema.optionalKey(
    metricField(NonNegInt, {
      description: "Daemon wakeups recorded over the idle period.",
      tier: "usageMetrics",
    })
  ),
  memoryMb: Schema.optionalKey(
    metricField(MemoryHistogram, {
      description: "Idle Daemon resident memory (RSS) samples.",
      tier: "usageMetrics",
      unit: HISTOGRAM_SPECS.memoryMb.unit,
      buckets: HISTOGRAM_SPECS.memoryMb.bounds,
    })
  ),
});

export type HeartbeatTelemetryReport = typeof HeartbeatTelemetryReport.Type;

/** Either an hourly rollup report or an idle Daemon daily heartbeat. */
export const TelemetryReport = Schema.Union([HourlyTelemetryReport, HeartbeatTelemetryReport]);

export type TelemetryReport = typeof TelemetryReport.Type;

/** An hourly Report as a Daemon queues it: `usage[].model` may be a served Model (ADR 0172). */
export const OutgoingHourlyReport = Schema.Struct({
  ...HourlyTelemetryReport.fields,
  usage: Schema.Array(Schema.Struct({ ...AgentUsageEntry.fields, model: OutgoingModel })).check(
    Schema.isMaxLength(TELEMETRY_MAX_USAGE_ENTRIES)
  ),
});

export type OutgoingHourlyReport = typeof OutgoingHourlyReport.Type;

export type OutgoingUsageEntry = OutgoingHourlyReport["usage"][number];

/** What a process queues, signs and sends; ingest decodes it as a `TelemetryReport`. */
export const OutgoingReport = Schema.Union([OutgoingHourlyReport, HeartbeatTelemetryReport]);

export type OutgoingReport = typeof OutgoingReport.Type;

export const isHourlyReport = (report: TelemetryReport): report is HourlyTelemetryReport =>
  report.kind === "hourly";

export const isHeartbeatReport = (report: OutgoingReport): report is HeartbeatTelemetryReport =>
  report.kind === "heartbeat";

/** Wire envelope sent to `TELEMETRY_INGEST_URL`: public identity, hybrid signatures and Report. */
export const SignedTelemetryEnvelope = Schema.Struct({
  identity: InstallationIdentityPublic,
  signatures: ReportSignatures,
  report: TelemetryReport,
});

export type SignedTelemetryEnvelope = typeof SignedTelemetryEnvelope.Type;

/** Strict decoder rejecting any undeclared property on a Telemetry Report. */
export const decodeTelemetryReport = Schema.decodeUnknownSync(TelemetryReport, {
  onExcessProperty: "error",
});

/** Strict JSON string decoder rejecting any undeclared property on a Telemetry Report. */
export const decodeTelemetryReportJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(TelemetryReport),
  { onExcessProperty: "error" }
);

/** The sender's own check before signing: as strict, but it also takes served Models. */
export const decodeOutgoingReport = Schema.decodeUnknownSync(OutgoingReport, {
  onExcessProperty: "error",
});

/** Strict decoder rejecting any undeclared property on a signed Telemetry envelope. */
export const decodeSignedTelemetryEnvelope = Schema.decodeUnknownSync(SignedTelemetryEnvelope, {
  onExcessProperty: "error",
});
