/**
 * Pure incremental hourly accumulator for Daemon Product Telemetry (ADR 0142, ENG-1383).
 * One state machine folds both live committed events and historic `state.sqlite` replays.
 */
import type {
  AgentSession,
  DomainEvent,
  EventEnvelope,
  ReplyStats,
  SessionId,
  Turn,
  TurnId,
  UsageBucket,
} from "@polaris/protocol";
import {
  CUSTOM_CATALOGUE_VALUE,
  emptyHistogram,
  HISTOGRAM_SPECS,
  histogramSampleCount,
  mergeHistograms,
  normalizeTelemetryHarness,
  foldOutgoingModel,
  ONBOARDING_MILESTONES,
  recordHistogramSample,
  TELEMETRY_MAX_USAGE_ENTRIES,
  TELEMETRY_SCHEMA_VERSION,
  toUtcHour,
  type OutgoingUsageEntry,
  type ErrorCounter,
  type ErrorTag,
  type FeatureCounter,
  type FeatureKey,
  type FixedHistogram,
  type OutgoingHourlyReport,
  type OnboardingMilestone,
  type SessionStartKind,
  type TelemetryHarness,
  type OutgoingModel,
  type ServedModel,
  type UtcHour,
} from "@polaris/telemetry/report";
import { Match, Predicate } from "effect";
import {
  classifyErrorTag,
  classifySessionStart,
  featureOfApproval,
  featureOfTurnItem,
  replyStatsFromTimings,
  resolveTurnModel,
  summarizeTurnReplies,
} from "./classify.ts";
import type { ReplyTimingInput, ReportMetadata, RollupOptions } from "./types.ts";

interface SessionTrack {
  readonly harness: string;
  model: string | null;
  serviceTier: string | null;
  sessionStart: SessionStartKind;
}

interface TurnTrack {
  started: boolean;
  readonly replyOrder: Array<string>;
  readonly replies: Map<string, ReplyStats>;
  readonly seenFeatureItems: Set<string>;
}

interface UsageAcc {
  readonly harness: TelemetryHarness;
  readonly model: OutgoingModel;
  readonly sessionStart: SessionStartKind;
  turns: number;
  replyOutputTokens: number;
  generationMs: number;
  ttftMs: FixedHistogram;
  tokensPerSec: FixedHistogram;
  turnDurationMs: FixedHistogram;
}

interface UnresolvedUsage {
  readonly sessionId: SessionId;
  readonly metrics: UsageAcc;
}

interface TokenOverlay {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

interface HourAcc {
  readonly usage: Map<string, UsageAcc>;
  readonly unresolved: Map<string, UnresolvedUsage>;
  readonly modelOutput: Map<SessionId, Map<string, { model: OutgoingModel; output: number }>>;
  readonly overlays: Map<string, TokenOverlay>;
  readonly features: Map<FeatureKey, number>;
  readonly errors: Map<ErrorTag, number>;
  readonly onboarding: Set<OnboardingMilestone>;
  ttftMs: FixedHistogram;
  tokensPerSec: FixedHistogram;
  turnDurationMs: FixedHistogram;
}

const createHourAcc = (): HourAcc => ({
  usage: new Map(),
  unresolved: new Map(),
  modelOutput: new Map(),
  overlays: new Map(),
  features: new Map(),
  errors: new Map(),
  onboarding: new Set(),
  ttftMs: emptyHistogram(HISTOGRAM_SPECS.ttftMs.bounds),
  tokensPerSec: emptyHistogram(HISTOGRAM_SPECS.tokensPerSec.bounds),
  turnDurationMs: emptyHistogram(HISTOGRAM_SPECS.turnDurationMs.bounds),
});

const usageKey = (
  harness: TelemetryHarness,
  model: OutgoingModel,
  sessionStart: SessionStartKind
): string => `${harness}|${model}|${sessionStart}`;

const clampNonNegInt = (value: number): number =>
  Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

const parseTimestampMs = (iso: string | null | undefined): number | null => {
  if (iso === null || iso === undefined) return null;
  const parsed = Date.parse(iso);

  return Number.isFinite(parsed) ? parsed : null;
};

const hourFromIso = (iso: string | null | undefined): UtcHour | null => {
  const ms = parseTimestampMs(iso);

  return ms === null ? null : toUtcHour(ms);
};

const optionalHistogram = (hist: FixedHistogram): FixedHistogram | undefined =>
  histogramSampleCount(hist) > 0 ? { counts: [...hist.counts] } : undefined;

const compareUsageEntries = (a: OutgoingUsageEntry, b: OutgoingUsageEntry): number =>
  a.harness.localeCompare(b.harness) ||
  a.model.localeCompare(b.model) ||
  a.sessionStart.localeCompare(b.sessionStart);

interface MutableUsageEntry {
  harness: TelemetryHarness;
  model: OutgoingModel;
  sessionStart: SessionStartKind;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  generationMs: number;
  ttftMs?: FixedHistogram;
  tokensPerSec?: FixedHistogram;
  turnDurationMs?: FixedHistogram;
}

interface MutableHistograms {
  ttftMs?: FixedHistogram;
  tokensPerSec?: FixedHistogram;
  turnDurationMs?: FixedHistogram;
}

const buildUsageEntry = (acc: UsageAcc, overlay: TokenOverlay | undefined): OutgoingUsageEntry => {
  const ttftMs = optionalHistogram(acc.ttftMs);
  const tokensPerSec = optionalHistogram(acc.tokensPerSec);
  const turnDurationMs = optionalHistogram(acc.turnDurationMs);

  const entry: MutableUsageEntry = {
    harness: acc.harness,
    model: acc.model,
    sessionStart: acc.sessionStart,
    turns: acc.turns,
    inputTokens: overlay?.inputTokens ?? 0,
    outputTokens: Math.max(acc.replyOutputTokens, overlay?.outputTokens ?? 0),
    cacheReadTokens: overlay?.cacheReadTokens ?? 0,
    cacheWriteTokens: overlay?.cacheWriteTokens ?? 0,
    generationMs: Math.round(acc.generationMs),
  };

  if (ttftMs !== undefined) entry.ttftMs = ttftMs;

  if (tokensPerSec !== undefined) entry.tokensPerSec = tokensPerSec;

  if (turnDurationMs !== undefined) entry.turnDurationMs = turnDurationMs;

  return entry;
};

const createUsageAcc = (
  harness: TelemetryHarness,
  model: OutgoingModel,
  sessionStart: SessionStartKind
): UsageAcc => ({
  harness,
  model,
  sessionStart,
  turns: 0,
  replyOutputTokens: 0,
  generationMs: 0,
  ttftMs: emptyHistogram(HISTOGRAM_SPECS.ttftMs.bounds),
  tokensPerSec: emptyHistogram(HISTOGRAM_SPECS.tokensPerSec.bounds),
  turnDurationMs: emptyHistogram(HISTOGRAM_SPECS.turnDurationMs.bounds),
});

const turnUsage = (
  bucket: HourAcc,
  sessionId: SessionId,
  harness: TelemetryHarness,
  model: OutgoingModel,
  sessionStart: SessionStartKind
): UsageAcc => {
  if (model === CUSTOM_CATALOGUE_VALUE) {
    const key = `${sessionStart}|${sessionId}`;
    const existing = bucket.unresolved.get(key);

    if (existing !== undefined) return existing.metrics;
    const metrics = createUsageAcc(harness, model, sessionStart);
    bucket.unresolved.set(key, { sessionId, metrics });

    return metrics;
  }

  const key = usageKey(harness, model, sessionStart);
  const existing = bucket.usage.get(key);

  if (existing !== undefined) return existing;
  const metrics = createUsageAcc(harness, model, sessionStart);
  bucket.usage.set(key, metrics);

  return metrics;
};

const trackModelOutput = (
  acc: HourAcc,
  sessionId: SessionId,
  rawModel: string,
  model: OutgoingModel,
  output: number
): void => {
  let candidates = acc.modelOutput.get(sessionId);

  if (candidates === undefined) {
    candidates = new Map();
    acc.modelOutput.set(sessionId, candidates);
  }

  const key = model === CUSTOM_CATALOGUE_VALUE ? `unknown:${rawModel}` : model;
  const total = (candidates.get(key)?.output ?? 0) + output;
  candidates.set(key, { model, output: total });
};

const highestOutputModel = (bucket: HourAcc, sessionId: SessionId): OutgoingModel => {
  let model: OutgoingModel = CUSTOM_CATALOGUE_VALUE;
  let output = -1;

  for (const candidate of bucket.modelOutput.get(sessionId)?.values() ?? []) {
    if (candidate.output > output || (candidate.output === output && candidate.model < model)) {
      model = candidate.model;
      output = candidate.output;
    }
  }

  return model;
};

const mergeUsage = (a: UsageAcc, b: UsageAcc): UsageAcc => ({
  ...a,
  turns: a.turns + b.turns,
  replyOutputTokens: a.replyOutputTokens + b.replyOutputTokens,
  generationMs: a.generationMs + b.generationMs,
  ttftMs: mergeHistograms(a.ttftMs, b.ttftMs),
  tokensPerSec: mergeHistograms(a.tokensPerSec, b.tokensPerSec),
  turnDurationMs: mergeHistograms(a.turnDurationMs, b.turnDurationMs),
});

const resolvedUsage = (bucket: HourAcc): ReadonlyMap<string, UsageAcc> => {
  if (bucket.unresolved.size === 0) return bucket.usage;
  const usage = new Map(bucket.usage);

  // Usage arrives after Turn events. Resolve on read so snapshots never mutate counts.
  for (const { sessionId, metrics } of bucket.unresolved.values()) {
    const model = highestOutputModel(bucket, sessionId);
    const key = usageKey(metrics.harness, model, metrics.sessionStart);
    const existing = usage.get(key);
    usage.set(key, existing === undefined ? { ...metrics, model } : mergeUsage(existing, metrics));
  }

  return usage;
};

const buildUsageEntries = (bucket: HourAcc): ReadonlyArray<OutgoingUsageEntry> => {
  const entries: Array<OutgoingUsageEntry> = [];

  for (const [key, acc] of resolvedUsage(bucket)) {
    if (acc.turns <= 0) continue;
    entries.push(buildUsageEntry(acc, bucket.overlays.get(key)));
  }

  if (entries.length <= TELEMETRY_MAX_USAGE_ENTRIES) return entries.toSorted(compareUsageEntries);

  return entries
    .toSorted((a, b) => b.turns - a.turns || compareUsageEntries(a, b))
    .slice(0, TELEMETRY_MAX_USAGE_ENTRIES)
    .toSorted(compareUsageEntries);
};

const buildFeatureCounters = (bucket: HourAcc): ReadonlyArray<FeatureCounter> => {
  const out: Array<FeatureCounter> = [];

  for (const [feature, count] of bucket.features) {
    if (count > 0) out.push({ feature, count });
  }

  return out.toSorted((a, b) => a.feature.localeCompare(b.feature));
};

const buildErrorCounters = (bucket: HourAcc): ReadonlyArray<ErrorCounter> => {
  const out: Array<ErrorCounter> = [];

  for (const [tag, count] of bucket.errors) {
    if (count > 0) out.push({ tag, count });
  }

  return out.toSorted((a, b) => a.tag.localeCompare(b.tag));
};

const buildOnboarding = (bucket: HourAcc): ReadonlyArray<OnboardingMilestone> =>
  ONBOARDING_MILESTONES.filter((milestone) => bucket.onboarding.has(milestone));

const materializeHour = (
  hour: UtcHour,
  bucket: HourAcc,
  meta: ReportMetadata
): OutgoingHourlyReport | null => {
  const usage = buildUsageEntries(bucket);
  const features = buildFeatureCounters(bucket);
  const errors = buildErrorCounters(bucket);
  const onboarding = buildOnboarding(bucket);

  if (
    usage.length === 0 &&
    features.length === 0 &&
    errors.length === 0 &&
    onboarding.length === 0
  ) {
    return null;
  }

  const ttftMs = optionalHistogram(bucket.ttftMs);
  const tokensPerSec = optionalHistogram(bucket.tokensPerSec);
  const turnDurationMs = optionalHistogram(bucket.turnDurationMs);

  const histograms: MutableHistograms = {};

  if (ttftMs !== undefined) histograms.ttftMs = ttftMs;

  if (tokensPerSec !== undefined) histograms.tokensPerSec = tokensPerSec;

  if (turnDurationMs !== undefined) histograms.turnDurationMs = turnDurationMs;

  return {
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    kind: "hourly",
    installationId: meta.installationId,
    processKind: "daemon",
    channel: meta.channel,
    appVersion: meta.appVersion,
    hour,
    origin: meta.origin,
    environment: meta.environment,
    histograms,
    usage,
    features,
    onboarding,
    errors,
  };
};

/** Incremental accumulator shared by live collection and historic `state.sqlite` replay. */
export interface RollupAccumulator {
  /** Seeds a pre-existing session's metadata without emitting milestones or feature counters. */
  readonly seedSession: (session: AgentSession, sessionStart?: SessionStartKind) => void;
  /** Seeds a pre-existing sweep task so subsequent `AttemptStarted` marks its session `loop-sweep`. */
  readonly seedSweepTask: (constellationId: string, taskId: string) => void;
  /** Applies one committed `EventEnvelope` in sequence order. */
  readonly step: (envelope: EventEnvelope, includeErrors?: boolean) => void;
  /** Drops unsent error counters without affecting other metrics. */
  readonly clearErrors: () => void;
  /** Records raw model-call timing (`requestedAt`, `startedAt`, `endedAt`, `outputTokens`) for an in-flight Turn. */
  readonly stepReplyTiming: (timing: ReplyTimingInput) => void;
  /** Overlays a `UsageBucket` (Agent Sessions only; `sessionId === null` is ignored). */
  readonly applyUsageBucket: (bucket: UsageBucket) => void;
  /** Sorted UTC hours currently accumulated. */
  readonly hours: () => ReadonlyArray<UtcHour>;
  /** Materializes one hour without evicting it (e.g. for `telemetry.lastReport`). */
  readonly snapshotHour: (hour: UtcHour, meta: ReportMetadata) => OutgoingHourlyReport | null;
  /** Materializes and evicts all hours strictly before `currentHour` (for live hourly flush). */
  readonly drainCompletedHours: (
    currentHour: UtcHour,
    meta: ReportMetadata
  ) => ReadonlyArray<OutgoingHourlyReport>;
  /** Materializes all non-empty accumulated hours in ascending `UtcHour` order. */
  readonly buildReports: (meta: ReportMetadata) => ReadonlyArray<OutgoingHourlyReport>;
}

const NO_SERVED_MODELS: ReadonlyMap<string, ServedModel> = new Map();

const noServedModels = () => NO_SERVED_MODELS;

/** Creates a pure, O(1)-per-event telemetry rollup accumulator. */
export const createRollupAccumulator = (options?: RollupOptions): RollupAccumulator => {
  const fromBeginning = options?.fromBeginning ?? options?.sinceHour === undefined;
  const sinceHour = options?.sinceHour;
  const untilHour = options?.untilHour;
  const servedModels = options?.servedModels ?? noServedModels;

  const sessions = new Map<SessionId, SessionTrack>();
  const sweepTasks = new Set<string>();
  const inFlightTurns = new Map<TurnId, TurnTrack>();
  const hours = new Map<UtcHour, HourAcc>();
  const recordedMilestones = new Set<OnboardingMilestone>();

  let firstActiveDay: string | null = null;
  let lastSequence = 0;

  const inWindow = (hour: UtcHour): boolean =>
    (sinceHour === undefined || hour >= sinceHour) && (untilHour === undefined || hour < untilHour);

  const hourBucket = (hour: UtcHour): HourAcc | null => {
    if (!inWindow(hour)) return null;
    let bucket = hours.get(hour);

    if (bucket === undefined) {
      bucket = createHourAcc();
      hours.set(hour, bucket);
    }

    return bucket;
  };

  const turnTrack = (turnId: TurnId): TurnTrack => {
    let track = inFlightTurns.get(turnId);

    if (track === undefined) {
      track = { started: false, replyOrder: [], replies: new Map(), seenFeatureItems: new Set() };
      inFlightTurns.set(turnId, track);
    }

    return track;
  };

  const recordReplyStats = (turnId: TurnId, itemId: string, stats: ReplyStats): void => {
    const track = turnTrack(turnId);

    if (!track.replies.has(itemId)) track.replyOrder.push(itemId);
    track.replies.set(itemId, stats);
  };

  const recordFeature = (hour: UtcHour | null, feature: FeatureKey): void => {
    if (hour === null) return;
    const bucket = hourBucket(hour);

    if (bucket === null) return;
    bucket.features.set(feature, (bucket.features.get(feature) ?? 0) + 1);
  };

  const recordError = (hour: UtcHour | null, tag: ErrorTag): void => {
    if (hour === null) return;
    const bucket = hourBucket(hour);

    if (bucket === null) return;
    bucket.errors.set(tag, (bucket.errors.get(tag) ?? 0) + 1);
  };

  const recordMilestone = (hour: UtcHour | null, milestone: OnboardingMilestone): void => {
    if (!fromBeginning || hour === null || recordedMilestones.has(milestone)) return;
    recordedMilestones.add(milestone);
    const bucket = hourBucket(hour);

    if (bucket !== null) bucket.onboarding.add(milestone);
  };

  const noteActiveDay = (hour: UtcHour | null): void => {
    if (!fromBeginning || hour === null) return;
    const day = hour.slice(0, 10);

    if (firstActiveDay === null) {
      firstActiveDay = day;

      return;
    }

    if (day > firstActiveDay) recordMilestone(hour, "returned-second-day");
  };

  const recordTurnMetrics = (bucket: HourAcc, acc: UsageAcc, turn: Turn, endedMs: number): void => {
    const track = inFlightTurns.get(turn.id);

    const replies =
      track === undefined
        ? []
        : track.replyOrder.flatMap((id) => {
            const stats = track.replies.get(id);

            return stats === undefined ? [] : [stats];
          });

    const summary = summarizeTurnReplies(replies);
    const startedMs = parseTimestampMs(turn.startedAt);
    const turnDurationMs = startedMs !== null && endedMs >= startedMs ? endedMs - startedMs : null;

    acc.turns += 1;
    acc.replyOutputTokens += summary.outputTokens;
    acc.generationMs += summary.generationMs;

    if (summary.ttftMs !== null) {
      acc.ttftMs = recordHistogramSample(acc.ttftMs, HISTOGRAM_SPECS.ttftMs.bounds, summary.ttftMs);
      bucket.ttftMs = recordHistogramSample(
        bucket.ttftMs,
        HISTOGRAM_SPECS.ttftMs.bounds,
        summary.ttftMs
      );
    }

    if (summary.tokensPerSec !== null) {
      acc.tokensPerSec = recordHistogramSample(
        acc.tokensPerSec,
        HISTOGRAM_SPECS.tokensPerSec.bounds,
        summary.tokensPerSec
      );
      bucket.tokensPerSec = recordHistogramSample(
        bucket.tokensPerSec,
        HISTOGRAM_SPECS.tokensPerSec.bounds,
        summary.tokensPerSec
      );
    }

    if (turnDurationMs !== null) {
      acc.turnDurationMs = recordHistogramSample(
        acc.turnDurationMs,
        HISTOGRAM_SPECS.turnDurationMs.bounds,
        turnDurationMs
      );
      bucket.turnDurationMs = recordHistogramSample(
        bucket.turnDurationMs,
        HISTOGRAM_SPECS.turnDurationMs.bounds,
        turnDurationMs
      );
    }
  };

  const recordsTurnMetrics = (turnId: TurnId): boolean =>
    options?.requireTurnStart !== true || inFlightTurns.get(turnId)?.started === true;

  const onTurnEnded = (turn: Turn, occurredAt: string): void => {
    const endedMs = parseTimestampMs(turn.endedAt ?? occurredAt);

    if (turn.status !== "completed" || turn.idleCompaction === true || endedMs === null) {
      inFlightTurns.delete(turn.id);

      return;
    }

    const session = sessions.get(turn.sessionId);

    if (session === undefined || !recordsTurnMetrics(turn.id)) {
      inFlightTurns.delete(turn.id);

      return;
    }

    const hour = toUtcHour(endedMs);

    noteActiveDay(hour);
    recordMilestone(hour, "first-turn-completed");

    const bucket = hourBucket(hour);

    if (bucket !== null) {
      const harness = normalizeTelemetryHarness(session.harness);

      const model = resolveTurnModel(
        turn.model ?? session.model,
        turn.serviceTier ?? session.serviceTier,
        servedModels()
      );

      const acc = turnUsage(bucket, turn.sessionId, harness, model, session.sessionStart);
      recordTurnMetrics(bucket, acc, turn, endedMs);
    }

    inFlightTurns.delete(turn.id);
  };

  const onSessionCreated = (
    event: Extract<DomainEvent, { readonly _tag: "SessionCreated" }>,
    hour: UtcHour | null
  ): void => {
    const sessionStart = classifySessionStart(event.session, event.actor, event.starter);

    sessions.set(event.session.id, {
      harness: event.session.harness,
      model: event.session.model,
      serviceTier: event.session.serviceTier,
      sessionStart,
    });

    noteActiveDay(hour);
    recordMilestone(hour, "first-session");

    if (sessionStart === "remote-agent") recordFeature(hour, "remote-agents");
    else if (sessionStart === "extension") recordFeature(hour, "extension-paired");
  };

  const onTaskDeclaredOrUpdated = (
    constellationId: string,
    taskId: string,
    hasSweep: boolean
  ): void => {
    if (hasSweep) sweepTasks.add(`${constellationId}:${taskId}`);
  };

  const onAttemptStarted = (
    constellationId: string,
    taskId: string,
    sessionId: SessionId
  ): void => {
    const session = sessions.get(sessionId);

    if (session === undefined) return;

    if (sweepTasks.has(`${constellationId}:${taskId}`)) {
      session.sessionStart = "loop-sweep";
    } else if (session.sessionStart === "interactive") {
      session.sessionStart = "constellation-worker";
    }
  };

  const onTurnItemCompleted = (
    event: Extract<DomainEvent, { readonly _tag: "TurnItemCompleted" }>,
    hour: UtcHour | null
  ): void => {
    const { item, turnId, subagentId } = event;

    if (
      subagentId === null &&
      Predicate.isTagged(item, "AssistantMessage") &&
      item.stats != null &&
      recordsTurnMetrics(turnId)
    ) {
      recordReplyStats(turnId, item.id, item.stats);
    }

    const feature = featureOfTurnItem(item);

    if (feature !== null) {
      const track = turnTrack(turnId);

      if (!track.seenFeatureItems.has(item.id)) {
        track.seenFeatureItems.add(item.id);
        recordFeature(hour, feature);
      }
    }
  };

  const applyEvent = (envelope: EventEnvelope, includeErrors = true): void => {
    if (envelope.sequence > 0) {
      if (lastSequence > 0 && envelope.sequence <= lastSequence) return;
      lastSequence = envelope.sequence;
    }

    const hour = hourFromIso(envelope.occurredAt);

    Match.value(envelope.event).pipe(
      Match.tags({
        WorkspaceRegistered: () => {
          recordMilestone(hour, "first-workspace");
        },
        SessionCreated: (e) => {
          onSessionCreated(e, hour);
        },
        SessionModelChanged: (e) => {
          const session = sessions.get(e.sessionId);

          if (session === undefined) return;
          session.model = e.model;

          if (e.serviceTier !== undefined) session.serviceTier = e.serviceTier;
        },
        SessionStateChanged: (e) => {
          if (e.state === "in-terminal") recordFeature(hour, "terminal");
          else if (includeErrors && (e.state === "failed" || e.state === "limited")) {
            recordError(hour, classifyErrorTag(e.reason, e.state));
          }
        },
        SessionReplySuggested: () => {
          recordFeature(hour, "suggested-reply");
        },
        AsideAsked: () => {
          recordFeature(hour, "asides");
        },
        TurnStarted: (e) => {
          turnTrack(e.turn.id).started = true;
        },
        TurnItemCompleted: (e) => {
          onTurnItemCompleted(e, hour);
        },
        TurnEnded: (e) => {
          onTurnEnded(e.turn, envelope.occurredAt);
        },
        ApprovalRequested: (e) => {
          const feature = featureOfApproval(e.request);

          if (feature !== null) recordFeature(hour, feature);
        },
        ReviewCheckoutOpened: () => {
          recordFeature(hour, "review");
        },
        RiskSummaryStarted: () => {
          recordFeature(hour, "review");
        },
        ConstellationStarted: () => {
          recordFeature(hour, "constellation");
        },
        TaskDeclared: (e) => {
          onTaskDeclaredOrUpdated(e.constellationId, e.task.id, e.task.sweep != null);
        },
        TaskEdited: (e) => {
          onTaskDeclaredOrUpdated(e.constellationId, e.task.id, e.task.sweep != null);
        },
        ProposalAccepted: (e) => {
          onTaskDeclaredOrUpdated(e.constellationId, e.task.id, e.task.sweep != null);
        },
        AttemptStarted: (e) => {
          onAttemptStarted(e.constellationId, e.attempt.taskId, e.attempt.sessionId);
        },
        LoopRoundStarted: () => {
          recordFeature(hour, "constellation-loop");
        },
        SweepStarted: (e) => {
          recordFeature(hour, "vulnerabilities");
          const session = e.sweep.sessionId === null ? undefined : sessions.get(e.sweep.sessionId);

          if (
            session !== undefined &&
            (e.sweep.pairing != null ||
              e.sweep.loopOrigin != null ||
              session.sessionStart === "constellation-worker")
          ) {
            session.sessionStart = "loop-sweep";
          }
        },
        VulnerabilityRecorded: () => {
          recordFeature(hour, "vulnerabilities");
        },
      }),
      Match.orElse(() => undefined)
    );
  };

  const applyUsageBucket = (bucket: UsageBucket): void => {
    if (bucket.sessionId === null) return;
    const session = sessions.get(bucket.sessionId);

    if (session === undefined) return;
    const hour = hourFromIso(bucket.hour);

    if (hour === null) return;
    const acc = hourBucket(hour);

    if (acc === null) return;

    const model = foldOutgoingModel(bucket.model, servedModels());
    const output = clampNonNegInt(bucket.tokens.output);

    if (bucket.harness === session.harness) {
      trackModelOutput(acc, bucket.sessionId, bucket.model, model, output);
    }

    const key = usageKey(normalizeTelemetryHarness(bucket.harness), model, session.sessionStart);

    const existing = acc.overlays.get(key) ?? {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };

    existing.inputTokens += clampNonNegInt(bucket.tokens.input);
    existing.outputTokens += output;
    existing.cacheReadTokens += clampNonNegInt(bucket.tokens.cacheRead);
    existing.cacheWriteTokens += clampNonNegInt(bucket.tokens.cacheWrite);
    acc.overlays.set(key, existing);
  };

  const sortedHours = (): ReadonlyArray<UtcHour> => [...hours.keys()].toSorted();

  const snapshotHour = (hour: UtcHour, meta: ReportMetadata): OutgoingHourlyReport | null => {
    const bucket = hours.get(hour);

    return bucket === undefined ? null : materializeHour(hour, bucket, meta);
  };

  const drainCompletedHours = (
    currentHour: UtcHour,
    meta: ReportMetadata
  ): ReadonlyArray<OutgoingHourlyReport> => {
    const out: Array<OutgoingHourlyReport> = [];

    for (const hour of sortedHours()) {
      if (hour >= currentHour) break;
      const bucket = hours.get(hour);

      hours.delete(hour);

      if (bucket === undefined) continue;
      const report = materializeHour(hour, bucket, meta);

      if (report !== null) out.push(report);
    }

    return out;
  };

  const buildReports = (meta: ReportMetadata): ReadonlyArray<OutgoingHourlyReport> => {
    const out: Array<OutgoingHourlyReport> = [];

    for (const hour of sortedHours()) {
      const bucket = hours.get(hour);

      if (bucket === undefined) continue;
      const report = materializeHour(hour, bucket, meta);

      if (report !== null) out.push(report);
    }

    return out;
  };

  const seedSession = (session: AgentSession, sessionStart?: SessionStartKind): void => {
    if (sessions.has(session.id)) return;
    sessions.set(session.id, {
      harness: session.harness,
      model: session.model,
      serviceTier: session.serviceTier,
      sessionStart: sessionStart ?? classifySessionStart(session, null, session.starter),
    });
  };

  const seedSweepTask = (constellationId: string, taskId: string): void => {
    sweepTasks.add(`${constellationId}:${taskId}`);
  };

  return {
    seedSession,
    seedSweepTask,
    step: applyEvent,
    clearErrors: () => {
      for (const hour of hours.values()) hour.errors.clear();
    },
    stepReplyTiming: (timing) => {
      recordReplyStats(timing.turnId, timing.itemId, replyStatsFromTimings(timing));
    },
    applyUsageBucket,
    hours: sortedHours,
    snapshotHour,
    drainCompletedHours,
    buildReports,
  };
};
