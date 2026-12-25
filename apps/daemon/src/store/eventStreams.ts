/**
 * Which stream an event belongs to: its Agent Session's or the Host's, and what the Host
 * stream leaves out for the feeds that serve it instead.
 */
import {
  DomainEvent,
  type SessionId,
  type Turn,
  VULNERABILITY_EVENT_TAGS,
} from "@polaris/protocol";
import { eachScheduleEvent } from "../schedules/eventTags.ts";

const hostEvent = () => null;

const bySessionId = (event: { readonly sessionId: SessionId }) => event.sessionId;

const byTurn = (event: { readonly turn: Turn }) => event.turn.sessionId;

/** The Agent Session an event belongs to, or null for Host-level events. */
export const sessionOf: (event: DomainEvent) => SessionId | null =
  DomainEvent.match<SessionId | null>({
    ConstellationStarted: hostEvent,
    ConstellationStateChanged: hostEvent,
    LeadChanged: hostEvent,
    LeadTargetChanged: hostEvent,
    LeadHandoverRequested: hostEvent,
    LeadHandoverCancelled: hostEvent,
    AttemptInterrupted: hostEvent,
    AttemptStale: hostEvent,
    AttemptFresh: hostEvent,
    WorkerInputDelivered: hostEvent,
    TaskDeclared: hostEvent,
    TaskEdited: hostEvent,
    TaskCanceled: hostEvent,
    TaskProposed: hostEvent,
    ProposalAccepted: hostEvent,
    ProposalDeclined: hostEvent,
    AttemptStarted: hostEvent,
    AttemptProgressed: hostEvent,
    AttemptClaimed: hostEvent,
    ClaimApproved: hostEvent,
    ClaimHandedUp: hostEvent,
    AttemptBlocked: hostEvent,
    AttemptUnblocked: hostEvent,
    AttemptNudged: hostEvent,
    AttemptAccepted: hostEvent,
    AttemptRejected: hostEvent,
    AttemptSettled: hostEvent,
    GatePromoted: hostEvent,
    NotificationQueued: hostEvent,
    LeadNotified: hostEvent,
    OperatorMessageSent: hostEvent,
    OperatorMessageHeld: hostEvent,
    OperatorMessageRouted: hostEvent,
    OperatorMessageResolved: hostEvent,
    PeerMessage: hostEvent,
    LogbookNoted: hostEvent,
    InspectionStarted: hostEvent,
    InspectionRecorded: hostEvent,
    InspectionEnded: hostEvent,
    NavigatorAttached: hostEvent,
    NavigatorReleased: hostEvent,
    NavigatorWatched: hostEvent,
    LeadProseChecked: hostEvent,
    QuestionEscalated: hostEvent,
    AttemptRecoveryContinued: hostEvent,
    LoopChecked: hostEvent,
    LoopCheckStarted: hostEvent,
    LoopCheckSpawned: hostEvent,
    LoopCheckSettled: hostEvent,
    LoopRoundStarted: hostEvent,
    LoopExited: hostEvent,
    LoopStopped: hostEvent,
    LoopCapRaised: hostEvent,
    LoopTightened: hostEvent,
    LoopRecheckRequested: hostEvent,
    LoopEnded: hostEvent,
    LoopHandedUp: hostEvent,
    ResourceDeclared: hostEvent,
    ResourceRemoved: hostEvent,
    ResourceLeaseCanceled: hostEvent,
    ResourceLeaseQueued: hostEvent,
    ResourceLeased: hostEvent,
    ResourceReleased: hostEvent,

    WorkspaceRegistered: hostEvent,
    WorkspaceUpdated: hostEvent,
    WorkspaceRemoved: hostEvent,
    WorktreeDetected: hostEvent,
    WorktreeRemoved: hostEvent,
    SessionCreated: (event) => event.session.id,
    SessionGrantRemembered: bySessionId,
    SessionStartLimitChanged: bySessionId,
    HostSessionStartLimitChanged: hostEvent,
    DataAccessRevoked: hostEvent,
    SessionStateChanged: bySessionId,
    SessionRenamed: bySessionId,
    SessionPinned: bySessionId,
    SessionSeenChanged: bySessionId,
    SessionResumeAtResetChanged: bySessionId,
    SessionCursorUpdated: bySessionId,
    SessionPermissionModeChanged: bySessionId,
    SessionModelChanged: bySessionId,
    SessionSetupChanged: bySessionId,
    SessionContextUsed: bySessionId,
    SessionCompacted: bySessionId,
    SessionReplySuggested: bySessionId,
    AsideAsked: bySessionId,
    AsideAnswered: bySessionId,
    AsideFailed: bySessionId,
    AsideStopped: bySessionId,
    AsideCleared: bySessionId,
    SessionNotified: bySessionId,
    SessionChildStopChanged: bySessionId,
    SessionBackgroundTasksChanged: bySessionId,
    SessionBackgroundCommandFailed: bySessionId,
    InterruptRequested: bySessionId,
    InterruptUnconfirmed: bySessionId,
    TurnStarted: byTurn,
    TurnItemCompleted: bySessionId,
    TurnEnded: byTurn,
    SubagentStarted: (event) => event.subagent.sessionId,
    SubagentEnded: (event) => event.subagent.sessionId,
    ApprovalRequested: (event) => event.request.sessionId,
    ApprovalResolved: bySessionId,
    ApprovalWithdrawn: bySessionId,
    CheckpointRecorded: bySessionId,
    TurnsAccepted: bySessionId,
    TurnsReverted: bySessionId,
    SessionPullRequestLinked: bySessionId,
    ReviewCheckoutOpened: hostEvent,
    ReviewCheckoutChanged: hostEvent,
    ReviewCheckoutRemoved: hostEvent,
    RiskSummaryStarted: hostEvent,
    RiskSummaryLayerChanged: hostEvent,
    RiskFindingsRecorded: hostEvent,
    RiskFindingLinked: hostEvent,
    RiskFindingResolved: hostEvent,
    RiskSummaryEnded: hostEvent,
    VerdictRecorded: hostEvent,
    CommentAdded: (event) => event.comment.sessionId,
    CommentEdited: bySessionId,
    CommentResolved: bySessionId,
    CommentReopened: bySessionId,
    CommentOutdated: bySessionId,
    TurnQueued: (event) => event.turn.sessionId,
    QueuedTurnEdited: bySessionId,
    QueuedTurnCancelled: bySessionId,
    SweepStarted: hostEvent,
    SweepFinished: hostEvent,
    VulnerabilityRecorded: hostEvent,
    VulnerabilityFound: hostEvent,
    VulnerabilityUpdated: hostEvent,
    VulnerabilityDismissalProposed: hostEvent,
    VulnerabilityDismissed: hostEvent,
    VulnerabilityReopened: hostEvent,
    VulnerabilityFixed: hostEvent,
    VulnerabilitiesMerged: hostEvent,
    ...eachScheduleEvent(hostEvent),
  });

/**
 * Event types the Host stream leaves out: per-item output, checkpoints and
 * context usage only matter to a Client that has the session open.
 */
export const sessionOnlyEventTypes: ReadonlyArray<DomainEvent["_tag"]> = [
  "TurnItemCompleted",
  "CheckpointRecorded",
  "SessionContextUsed",
  "SessionCompacted",
  "AsideAsked",
  "AsideAnswered",
  "AsideFailed",
  "AsideStopped",
  "AsideCleared",
];

/**
 * Risk Summaries and Verdicts: recorded on the Host, but served by the
 * review RPCs (`review.watchRiskSummary`, `review.verdicts`), not the Host stream.
 */
export const reviewOnlyEventTypes: ReadonlyArray<DomainEvent["_tag"]> = [
  "RiskSummaryStarted",
  "RiskSummaryLayerChanged",
  "RiskFindingsRecorded",
  "RiskFindingLinked",
  "RiskFindingResolved",
  "RiskSummaryEnded",
  "VerdictRecorded",
];

/**
 * A Constellation's contents: served by its own `constellation.subscribe` stream. The Host
 * stream keeps events that change its listing (started, state, Lead and Navigator).
 */
export const constellationOnlyEventTypes: ReadonlyArray<DomainEvent["_tag"]> = [
  "TaskDeclared",
  "TaskEdited",
  "TaskCanceled",
  "TaskProposed",
  "ProposalAccepted",
  "ProposalDeclined",
  "AttemptStarted",
  "AttemptProgressed",
  "AttemptClaimed",
  "ClaimApproved",
  "ClaimHandedUp",
  "AttemptBlocked",
  "AttemptUnblocked",
  "AttemptNudged",
  "AttemptAccepted",
  "AttemptRejected",
  "AttemptSettled",
  "GatePromoted",
  "NotificationQueued",
  "LeadNotified",
  "OperatorMessageSent",
  "OperatorMessageHeld",
  "OperatorMessageRouted",
  "OperatorMessageResolved",
  "PeerMessage",
  "LogbookNoted",
  "InspectionStarted",
  "InspectionRecorded",
  "InspectionEnded",
  "NavigatorWatched",
  "QuestionEscalated",
  "AttemptRecoveryContinued",
  "LoopChecked",
  "LoopCheckStarted",
  "LoopCheckSpawned",
  "LoopCheckSettled",
  "LoopRoundStarted",
  "LoopExited",
  "LoopStopped",
  "LoopCapRaised",
  "LoopTightened",
  "LoopRecheckRequested",
  "LoopEnded",
  "LoopHandedUp",
];

/**
 * Everything the Host stream leaves out: `vulnerabilities.watch` serves the Vulnerability events,
 * and `data.sources.watch` what a `DataAccessRevoked` changed.
 */
export const hostOmittedEventTypes: ReadonlyArray<DomainEvent["_tag"]> = [
  ...sessionOnlyEventTypes,
  ...reviewOnlyEventTypes,
  ...constellationOnlyEventTypes,
  ...VULNERABILITY_EVENT_TAGS,
  "DataAccessRevoked",
];

export const isHostStreamEvent = (event: DomainEvent): boolean =>
  !hostOmittedEventTypes.includes(event._tag);

/**
 * Events only Clients that announced `session.subagents` get: a Subagent's
 * lifecycle and its own items. Older Clients would show those items as the Turn's.
 */
export const isSubagentEvent = (event: DomainEvent): boolean =>
  DomainEvent.matchOrElse(
    event,
    {
      SubagentStarted: () => true,
      SubagentEnded: () => true,
      TurnItemCompleted: (completed) => completed.subagentId !== null,
    },
    () => false
  );
