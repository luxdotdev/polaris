/**
 * Daemon Product Telemetry hourly rollup fold (ADR 0142, ENG-1383).
 * One pure fold serves both live incremental collection and read-only `state.sqlite` replay.
 */
export { createRollupAccumulator, type RollupAccumulator } from "./accumulator.ts";

export {
  classifyErrorTag,
  classifySessionStart,
  featureOfApproval,
  featureOfTurnItem,
  replyStatsFromTimings,
  resolveTurnModel,
  summarizeTurnReplies,
  type TurnReplySummary,
} from "./classify.ts";

export { foldAsyncEvents, foldEvents, isRollupLiveItem } from "./fold.ts";

export {
  foldStateSqlite,
  iterateStateSqliteEvents,
  iterateUsageSqliteBuckets,
  type FoldStateSqliteOptions,
  type StateSqliteReadOptions,
} from "./sqliteReader.ts";

export {
  ROLLUP_EVENT_TYPE_SET,
  ROLLUP_EVENT_TYPES,
  ROLLUP_METADATA_EVENT_TYPES,
  type FoldEventsOptions,
  type ReplyTimingInput,
  type ReportMetadata,
  type RollupOptions,
} from "./types.ts";
