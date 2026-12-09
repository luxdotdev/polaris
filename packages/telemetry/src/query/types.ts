/**
 * Shared types, filter schema, and row schemas for telemetry dashboard queries
 * (`W1` internal dashboards and `W2` public `/stats`, ADR 0142, ENG-1382).
 */
import { Schema } from "effect";
import { TelemetryProcessKind } from "@polaris/protocol";
import { TelemetryChannel } from "../consent.ts";
import { PerformanceClass } from "../performanceClass.ts";
import {
  AppVersion,
  ErrorTag,
  FeatureKey,
  OnboardingMilestone,
  SessionStartKind,
  TelemetryOrigin,
} from "../schema.ts";

/** Subset of `fetch` required by the Axiom query client; global `fetch` satisfies it. */
export type TelemetryFetcher = (url: string, init: RequestInit) => Promise<Response>;

const IsoTimestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/)
);

const IsoDay = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

export const TelemetryQueryFilter = Schema.Struct({
  /** Preset window in days (7, 30 or 90). Used when `startTime` is omitted. */
  rangeDays: Schema.optionalKey(Schema.Literals([7, 30, 90])),
  /** Inclusive UTC ISO start timestamp. */
  startTime: Schema.optionalKey(IsoTimestamp),
  /** Exclusive UTC ISO end timestamp (defaults to now / latest fixture hour). */
  endTime: Schema.optionalKey(IsoTimestamp),
  channel: Schema.optionalKey(TelemetryChannel),
  appVersion: Schema.optionalKey(AppVersion),
  performanceClass: Schema.optionalKey(PerformanceClass),
  sessionStart: Schema.optionalKey(SessionStartKind),
  /** Live Reports, backfill seeds, or both when omitted. */
  origin: Schema.optionalKey(TelemetryOrigin),
  processKind: Schema.optionalKey(TelemetryProcessKind),
  /** Privacy floor: models/buckets with fewer active Hosts fold into `"Other"`. */
  minHosts: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
});

export type TelemetryQueryFilter = typeof TelemetryQueryFilter.Type;

export const HeadlineSummary = Schema.Struct({
  outputTokens: Schema.Number,
  turns: Schema.Number,
  activeHosts: Schema.Number,
  medianTokensPerSec: Schema.NullOr(Schema.Number),
  previousOutputTokens: Schema.Number,
  previousTurns: Schema.Number,
  previousActiveHosts: Schema.Number,
  previousMedianTokensPerSec: Schema.NullOr(Schema.Number),
});

export type HeadlineSummary = typeof HeadlineSummary.Type;

export const DailyModelShareRow = Schema.Struct({
  day: IsoDay,
  model: Schema.String,
  harness: Schema.String,
  sessionStart: SessionStartKind,
  turns: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cacheReadTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  activeHosts: Schema.Number,
});

export type DailyModelShareRow = typeof DailyModelShareRow.Type;

export const ModelReachPreferenceRow = Schema.Struct({
  day: IsoDay,
  model: Schema.String,
  activeHosts: Schema.Number,
  totalHosts: Schema.Number,
  reachShare: Schema.Number,
  preferredHosts: Schema.Number,
  preferenceShare: Schema.Number,
});

export type ModelReachPreferenceRow = typeof ModelReachPreferenceRow.Type;

export const ModelSpeedRow = Schema.Struct({
  model: Schema.String,
  harness: Schema.String,
  turns: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cacheReadTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  medianTokensPerSec: Schema.NullOr(Schema.Number),
  medianTtftMs: Schema.NullOr(Schema.Number),
  activeHosts: Schema.Number,
});

export type ModelSpeedRow = typeof ModelSpeedRow.Type;

export const EnvironmentMixDimension = Schema.Literals(["harness", "os", "performanceClass"]);

export type EnvironmentMixDimension = typeof EnvironmentMixDimension.Type;

export const EnvironmentMixRow = Schema.Struct({
  dimension: EnvironmentMixDimension,
  bucket: Schema.String,
  activeHosts: Schema.Number,
  share: Schema.Number,
});

export type EnvironmentMixRow = typeof EnvironmentMixRow.Type;

export const PerformanceBudgetRow = Schema.Struct({
  bucketTime: IsoTimestamp,
  channel: TelemetryChannel,
  appVersion: Schema.String,
  performanceClass: PerformanceClass,
  p50WorkspaceSwitchMs: Schema.NullOr(Schema.Number),
  p95WorkspaceSwitchMs: Schema.NullOr(Schema.Number),
  p50FrameBudgetMs: Schema.NullOr(Schema.Number),
  p95FrameBudgetMs: Schema.NullOr(Schema.Number),
  p50MemoryMb: Schema.NullOr(Schema.Number),
  p95MemoryMb: Schema.NullOr(Schema.Number),
  p50CpuPct: Schema.NullOr(Schema.Number),
  p95CpuPct: Schema.NullOr(Schema.Number),
  sampleReports: Schema.Number,
});

export type PerformanceBudgetRow = typeof PerformanceBudgetRow.Type;

export const FeatureAdoptionRow = Schema.Struct({
  feature: FeatureKey,
  totalCount: Schema.Number,
  activeHosts: Schema.Number,
});

export type FeatureAdoptionRow = typeof FeatureAdoptionRow.Type;

export const OnboardingFunnelRow = Schema.Struct({
  milestone: OnboardingMilestone,
  hosts: Schema.Number,
});

export type OnboardingFunnelRow = typeof OnboardingFunnelRow.Type;

export const ReliabilityRow = Schema.Struct({
  tag: ErrorTag,
  totalCount: Schema.Number,
  affectedHosts: Schema.Number,
});

export type ReliabilityRow = typeof ReliabilityRow.Type;

export class TelemetryQueryError extends Schema.TaggedError<TelemetryQueryError>()(
  "TelemetryQueryError",
  {
    reason: Schema.Literals(["http-error", "decode-error", "invalid-filter", "network-error"]),
    status: Schema.optionalKey(Schema.Int),
    message: Schema.String,
  }
) {}

/** Unified dashboard query interface backed either by Axiom APL or in-memory fixtures. */
export interface TelemetryQuerySource {
  readonly headline: (filter: TelemetryQueryFilter) => Promise<HeadlineSummary>;
  readonly dailyModelShare: (
    filter: TelemetryQueryFilter
  ) => Promise<ReadonlyArray<DailyModelShareRow>>;
  readonly reachAndPreference: (
    filter: TelemetryQueryFilter
  ) => Promise<ReadonlyArray<ModelReachPreferenceRow>>;
  readonly modelSpeed: (filter: TelemetryQueryFilter) => Promise<ReadonlyArray<ModelSpeedRow>>;
  readonly environmentMix: (
    filter: TelemetryQueryFilter
  ) => Promise<ReadonlyArray<EnvironmentMixRow>>;
  readonly performanceBudgets: (
    filter: TelemetryQueryFilter
  ) => Promise<ReadonlyArray<PerformanceBudgetRow>>;
  readonly featureAdoption: (
    filter: TelemetryQueryFilter
  ) => Promise<ReadonlyArray<FeatureAdoptionRow>>;
  readonly onboardingFunnel: (
    filter: TelemetryQueryFilter
  ) => Promise<ReadonlyArray<OnboardingFunnelRow>>;
  readonly reliability: (filter: TelemetryQueryFilter) => Promise<ReadonlyArray<ReliabilityRow>>;
}
