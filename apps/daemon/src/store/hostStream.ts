/** Which events the Host stream carries, and which only a narrower stream or RPC serves. */
import type { DomainEvent } from "@polaris/protocol";

/**
 * Event types the Host stream leaves out: per-item output, checkpoints and
 * context usage only matter to a Client that has the session open.
 */
export const sessionOnlyEventTypes: ReadonlyArray<DomainEvent["_tag"]> = [
  "TurnItemCompleted",
  "CheckpointRecorded",
  "SessionContextUsed",
  "SessionCompacted",
];

/**
 * Risk Summaries and Verdicts: recorded on the Host, but served by the
 * review RPCs (`review.watchRiskSummary`, `review.verdicts`), not the Host stream.
 */
export const reviewOnlyEventTypes: ReadonlyArray<DomainEvent["_tag"]> = [
  "RiskSummaryStarted",
  "RiskSummaryLayerChanged",
  "RiskFindingsRecorded",
  "RiskFindingResolved",
  "RiskSummaryEnded",
  "VerdictRecorded",
];

/**
 * A Constellation's contents: served by its own `constellation.subscribe` stream. The Host
 * stream keeps only the events that change its listing (started, state, Lead).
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
  "OperatorMessageResolved",
  "PeerMessage",
  "LogbookNoted",
  "InspectionStarted",
  "InspectionRecorded",
  "InspectionEnded",
  "AttemptRecoveryContinued",
  "LoopChecked",
  "LoopRoundStarted",
  "LoopExited",
  "LoopStopped",
  "LoopCapRaised",
  "LoopRecheckRequested",
  "LoopEnded",
  "LoopHandedUp",
];

/** Everything the Host stream leaves out. */
export const hostOmittedEventTypes: ReadonlyArray<DomainEvent["_tag"]> = [
  ...sessionOnlyEventTypes,
  ...reviewOnlyEventTypes,
  ...constellationOnlyEventTypes,
];

export const isHostStreamEvent = (event: DomainEvent): boolean =>
  !hostOmittedEventTypes.includes(event._tag);
