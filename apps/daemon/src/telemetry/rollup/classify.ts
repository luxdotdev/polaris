/**
 * Pure classification and metric helpers for the Daemon telemetry rollup fold
 * (ADR 0142, ENG-1383). Every output value belongs to a closed enum or numeric metric.
 */
import {
  type Actor,
  type AgentSession,
  type ApprovalRequest,
  ReplyStats,
  type Starter,
  type TurnItem,
} from "@polaris/protocol";
import {
  CUSTOM_CATALOGUE_VALUE,
  foldOutgoingModel,
  normalizeTelemetryModel,
  type ErrorTag,
  type FeatureKey,
  type SessionStartKind,
  type OutgoingModel,
  type ServedModel,
} from "@polaris/telemetry/report";
import { Predicate } from "effect";

const ERROR_PATTERNS: ReadonlyArray<readonly [RegExp, ErrorTag]> = [
  [/rate.?limit|usage limit|quota|too many requests|\b429\b|overloaded/, "harness-rate-limited"],
  [/timed?\s*out|timeout/, "harness-timeout"],
  [
    /\bauth\b|sign.?in|logged out|login|unauthorized|\b401\b|credential|token expired/,
    "harness-auth-required",
  ],
  [
    /\bspawn\b|enoent|not installed|could not start|failed to start|failed to open/,
    "harness-spawn-failed",
  ],
  [/exited|stopped before|crashed|killed|sigterm|sigkill|broken pipe/, "harness-exited"],
  [/protocol|json-?rpc|malformed|invalid frame|schema/, "harness-protocol-error"],
  [/\bworktree\b|\bgit\b/, "git-error"],
  [/\bssh\b/, "ssh-failed"],
  [/\brelay\b/, "relay-disconnected"],
  [/sqlite|database|event store|\bstore\b/, "store-error"],
  [/\blsp\b|language server/, "lsp-error"],
  [/\bipc\b/, "ipc-error"],
  [/\brpc\b|disconnected|connection closed/, "rpc-disconnected"],
];

/** Maps a Daemon session failure or rate-limit reason into the closed `ErrorTag` enum. */
export const classifyErrorTag = (
  reason: string | null | undefined,
  state?: "failed" | "limited"
): ErrorTag => {
  if (state === "limited") return "harness-rate-limited";

  if (reason === null || reason === undefined) return "unknown";
  const lowered = reason.trim().toLowerCase();

  if (lowered.length === 0) return "unknown";

  for (const [pattern, tag] of ERROR_PATTERNS) {
    if (pattern.test(lowered)) return tag;
  }

  return "unknown";
};

/** Derives the initial `SessionStartKind` from a `SessionCreated` event. */
export const classifySessionStart = (
  session: Pick<AgentSession, "origin" | "worker" | "starter">,
  actor: Actor | null,
  starter: Starter
): SessionStartKind => {
  if (session.origin === "reviewer" || session.origin === "walkthrough") return "reviewer";

  if (session.worker != null) return "constellation-worker";

  if (
    Predicate.isTagged(starter, "RemoteAgent") ||
    Predicate.isTagged(session.starter, "RemoteAgent") ||
    (actor !== null && Predicate.isTagged(actor, "RemoteAgent"))
  ) {
    return "remote-agent";
  }

  if (
    Predicate.isTagged(starter, "Extension") ||
    Predicate.isTagged(session.starter, "Extension") ||
    (actor !== null && Predicate.isTagged(actor, "Extension"))
  ) {
    return "extension";
  }

  return "interactive";
};

/** Resolves a Turn's raw Model and service tier into a Model a Report may carry. */
export const resolveTurnModel = (
  model: string | null | undefined,
  serviceTier: string | null | undefined,
  served: ReadonlyMap<string, ServedModel>
): OutgoingModel => {
  if (model === null || model === undefined) return CUSTOM_CATALOGUE_VALUE;

  if (serviceTier === "priority" && !model.trim().toLowerCase().endsWith("-fast")) {
    const fastCandidate = normalizeTelemetryModel(`${model}-fast`);

    if (fastCandidate !== CUSTOM_CATALOGUE_VALUE) return fastCandidate;
  }

  return foldOutgoingModel(model, served);
};

/** Converts raw model-call timestamps (`requestedAt`, `startedAt`, `endedAt`) into `ReplyStats`. */
export const replyStatsFromTimings = (timing: {
  readonly requestedAt: number | null;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly outputTokens: number;
}): ReplyStats => {
  const latencyMs =
    timing.requestedAt !== null &&
    Number.isFinite(timing.requestedAt) &&
    Number.isFinite(timing.startedAt) &&
    timing.startedAt >= timing.requestedAt
      ? Math.round(timing.startedAt - timing.requestedAt)
      : null;

  const durationMs =
    Number.isFinite(timing.startedAt) &&
    Number.isFinite(timing.endedAt) &&
    timing.endedAt >= timing.startedAt
      ? Math.round(timing.endedAt - timing.startedAt)
      : null;

  const outputTokens =
    Number.isFinite(timing.outputTokens) && timing.outputTokens > 0
      ? Math.trunc(timing.outputTokens)
      : 0;

  return new ReplyStats({ outputTokens, latencyMs, durationMs });
};

/** Aggregated reply timing and output summary for one completed Agent Session Turn. */
export interface TurnReplySummary {
  readonly ttftMs: number | null;
  readonly generationMs: number;
  readonly outputTokens: number;
  readonly tokensPerSec: number | null;
}

/**
 * Summarizes deduplicated `ReplyStats` for a Turn.
 * TTFT is the first valid `latencyMs` (`startedAt - requestedAt`);
 * `tokensPerSec` uses active generation time (`durationMs`) only, excluding tool wait.
 */
export const summarizeTurnReplies = (replies: ReadonlyArray<ReplyStats>): TurnReplySummary => {
  let ttftMs: number | null = null;
  let outputTokens = 0;
  let timedOutputTokens = 0;
  let generationMs = 0;

  for (const stats of replies) {
    if (
      ttftMs === null &&
      stats.latencyMs !== null &&
      Number.isFinite(stats.latencyMs) &&
      stats.latencyMs >= 0
    ) {
      ttftMs = Math.round(stats.latencyMs);
    }

    const tokens =
      Number.isFinite(stats.outputTokens) && stats.outputTokens > 0
        ? Math.trunc(stats.outputTokens)
        : 0;

    outputTokens += tokens;

    if (stats.durationMs !== null && Number.isFinite(stats.durationMs) && stats.durationMs > 0) {
      const duration = Math.round(stats.durationMs);

      generationMs += duration;
      timedOutputTokens += tokens;
    }
  }

  const tokensPerSec =
    timedOutputTokens > 0 && generationMs > 0 ? (timedOutputTokens * 1_000) / generationMs : null;

  return { ttftMs, generationMs, outputTokens, tokensPerSec };
};

/** Extracts a telemetry `FeatureKey` from a completed `TurnItem`, or `null` if none applies. */
export const featureOfTurnItem = (item: TurnItem): FeatureKey | null => {
  if (!Predicate.isTagged(item, "ToolCall")) return null;

  if (item.computerUse != null) return "computer-use";

  if (item.mcp?.tool === "visualize") return "visualizations";

  return null;
};

/** Extracts a telemetry `FeatureKey` from an `ApprovalRequest`, or `null` if none applies. */
export const featureOfApproval = (request: ApprovalRequest): FeatureKey | null => {
  if (
    request.kind === "computer-use" ||
    request.kind === "app" ||
    request.kind === "headed-input"
  ) {
    return "computer-use";
  }

  if (request.dataSource !== undefined || request.dataWrite !== undefined) return "data";

  if (request.origin !== undefined) return "requests";

  return null;
};
