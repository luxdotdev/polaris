/**
 * Shared types and event filter list for the Daemon hourly telemetry rollup fold
 * (ADR 0142, ENG-1383). Pure data contracts shared by live collection and historic replay.
 */
import type { DomainEvent, SessionId, TurnId, UsageBucket } from "@polaris/protocol";
import type {
  AppVersion,
  ServedModel,
  TelemetryChannel,
  TelemetryEnvironment,
  TelemetryOrigin,
  UtcHour,
} from "@polaris/telemetry/report";
import type { TelemetryInstallationId } from "@polaris/protocol";

/** Process identity and environment envelope attached when materializing hourly Reports. */
export interface ReportMetadata {
  readonly installationId: TelemetryInstallationId;
  readonly channel: TelemetryChannel;
  readonly appVersion: AppVersion;
  readonly origin: TelemetryOrigin;
  readonly environment: TelemetryEnvironment;
}

/** Raw model-call timing input (matching harness replyStats timers) for callers without `ReplyStats`. */
export interface ReplyTimingInput {
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly itemId: string;
  readonly requestedAt: number | null;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly outputTokens: number;
}

/** Options controlling hour windowing and onboarding milestone tracking. */
export interface RollupOptions {
  /**
   * True when folding from sequence 0 (enables one-time onboarding milestone detection).
   * Defaults to `true` when `sinceHour` is unset, otherwise `false`.
   */
  readonly fromBeginning?: boolean;
  /** Live collection excludes Turn metrics if the Turn started before subscription. */
  readonly requireTurnStart?: boolean;
  /** Inclusive lower UTC hour bound for emitted buckets; earlier events still seed session metadata. */
  readonly sinceHour?: UtcHour;
  /** Exclusive upper UTC hour bound for emitted buckets. */
  readonly untilHour?: UtcHour;
  /** The Models polaris.lux.dev knows beyond this build, read at every fold (ADR 0172). */
  readonly servedModels?: (() => ReadonlyMap<string, ServedModel>) | undefined;
}

/** Input options for one-shot folding over an event iterator. */
export interface FoldEventsOptions extends RollupOptions {
  /** Optional `usage.sqlite` / `UsageIndex` buckets to overlay token breakdowns (Agent Sessions only). */
  readonly usageBuckets?: Iterable<UsageBucket>;
  /** Optional raw reply timings (if not already embedded on `AssistantMessage.stats`). */
  readonly replyTimings?: Iterable<ReplyTimingInput>;
}

/** Closed set of `DomainEvent` tags inspected by the telemetry rollup fold. */
export const ROLLUP_EVENT_TYPES: ReadonlyArray<DomainEvent["_tag"]> = [
  "WorkspaceRegistered",
  "SessionCreated",
  "SessionModelChanged",
  "SessionStateChanged",
  "SessionReplySuggested",
  "AsideAsked",
  "TurnStarted",
  "TurnItemCompleted",
  "TurnEnded",
  "ApprovalRequested",
  "ReviewCheckoutOpened",
  "RiskSummaryStarted",
  "ConstellationStarted",
  "TaskDeclared",
  "TaskEdited",
  "ProposalAccepted",
  "AttemptStarted",
  "LoopRoundStarted",
  "SweepStarted",
  "VulnerabilityRecorded",
];

/** Event tags needed to reconstruct session identity before a `--since` window. */
export const ROLLUP_METADATA_EVENT_TYPES: ReadonlyArray<DomainEvent["_tag"]> = [
  "SessionCreated",
  "SessionModelChanged",
  "TaskDeclared",
  "TaskEdited",
  "ProposalAccepted",
  "AttemptStarted",
  "SweepStarted",
];

export const ROLLUP_EVENT_TYPE_SET: ReadonlySet<DomainEvent["_tag"]> = new Set(ROLLUP_EVENT_TYPES);
