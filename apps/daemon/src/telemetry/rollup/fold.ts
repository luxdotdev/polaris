/**
 * One-shot and streaming entry points over the pure rollup accumulator (ADR 0142, ENG-1383).
 * Both live subscriptions and historic `state.sqlite` replays execute the exact same fold.
 */
import type { EventEnvelope } from "@polaris/protocol";
import type { HourlyTelemetryReport } from "@polaris/telemetry/report";
import { Predicate } from "effect";
import type { LiveItem } from "../../store/hub.ts";
import { createRollupAccumulator } from "./accumulator.ts";
import { ROLLUP_EVENT_TYPE_SET, type FoldEventsOptions, type ReportMetadata } from "./types.ts";

/**
 * Pure fold from any synchronous iterator of committed `EventEnvelope`s (plus optional
 * `UsageBucket`s and raw reply timings) into sorted hourly `HourlyTelemetryReport`s.
 */
export const foldEvents = (
  events: Iterable<EventEnvelope>,
  meta: ReportMetadata,
  options?: FoldEventsOptions
): ReadonlyArray<HourlyTelemetryReport> => {
  const acc = createRollupAccumulator(options);

  if (options?.replyTimings !== undefined) {
    for (const timing of options.replyTimings) acc.stepReplyTiming(timing);
  }

  for (const envelope of events) acc.step(envelope);

  if (options?.usageBuckets !== undefined) {
    for (const bucket of options.usageBuckets) acc.applyUsageBucket(bucket);
  }

  return acc.buildReports(meta);
};

/**
 * Async variant of `foldEvents` for async iterators of committed `EventEnvelope`s.
 */
export const foldAsyncEvents = async (
  events: AsyncIterable<EventEnvelope>,
  meta: ReportMetadata,
  options?: FoldEventsOptions
): Promise<ReadonlyArray<HourlyTelemetryReport>> => {
  const acc = createRollupAccumulator(options);

  if (options?.replyTimings !== undefined) {
    for (const timing of options.replyTimings) acc.stepReplyTiming(timing);
  }

  for await (const envelope of events) acc.step(envelope);

  if (options?.usageBuckets !== undefined) {
    for (const bucket of options.usageBuckets) acc.applyUsageBucket(bucket);
  }

  return acc.buildReports(meta);
};

/**
 * Cheap `EventStore.subscribe` filter that rejects ephemeral deltas/progress and unrelated
 * events before they enter a live telemetry subscriber's queue.
 */
export const isRollupLiveItem = (item: LiveItem): boolean =>
  Predicate.isTagged(item, "Event") && ROLLUP_EVENT_TYPE_SET.has(item.envelope.event._tag);
