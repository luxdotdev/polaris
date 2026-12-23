/**
 * Capability gating: the capability a Client must have announced to be sent an event, so an
 * older Client never receives a tag it can't decode (see the store README).
 */
import { type ApprovalKind, type Capability, DomainEvent } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import { eachScheduleEvent } from "../schedules/eventTags.ts";

/** The capability a Client needs to decode an approval of `kind`, or null for the kinds all decode. */
export const approvalCapability = (kind: ApprovalKind): Capability | null =>
  Match.value(kind).pipe(
    Match.when("grant", (): Capability => "session.grants"),
    Match.when("secret", (): Capability => "approval.secret"),
    Match.whenOr("app", "headed-input", "computer-use", (): Capability => "computer-use"),
    Match.orElse(() => null)
  );

/** Every capability `eventCapability` can ask for. */
export const gatingCapabilities: ReadonlyArray<Capability> = [
  "session.grants",
  "workspace.setup",
  "session.accept",
  "review.checkouts",
  "constellation",
  "constellation.logbook",
  "constellation.navigator",
  "constellation.navigator-messages",
  "constellation.prose-checks",
  "constellation.loops",
  "constellation.loop-tighten",
  "constellation.retarget",
  "constellation.held-messages",
  "host.resources",
  "session.child-stop",
  "session.background-tasks",
  "session.background-command-failed",
  "session.interrupt-requested",
  "session.compaction",
  "sessions.suggested-replies",
  "session.asides",
  "session.notify",
  "session.pin",
  "session.unseen",
  "session.limited",
  "approval.secret",
  "computer-use",
  "session.comments",
  "session.queued-turns",
  "schedules",
];

const needs = (capability: Capability) => (): Capability => capability;

/**
 * The capability a Client must have announced to be sent an event, or null
 * for events every Client decodes. An older Client can't decode newer tags.
 */
export const eventCapability = (event: DomainEvent): Capability | null =>
  DomainEvent.matchOrElse(
    event,
    {
      ConstellationStarted: needs("constellation"),
      ConstellationStateChanged: needs("constellation"),
      LeadChanged: needs("constellation"),
      LeadTargetChanged: needs("constellation.retarget"),
      LeadHandoverRequested: needs("constellation"),
      LeadHandoverCancelled: needs("constellation"),
      AttemptInterrupted: needs("constellation"),
      AttemptStale: needs("constellation"),
      AttemptFresh: needs("constellation"),
      WorkerInputDelivered: needs("constellation"),
      TaskDeclared: needs("constellation"),
      TaskEdited: needs("constellation"),
      TaskCanceled: needs("constellation"),
      TaskProposed: needs("constellation"),
      ProposalAccepted: needs("constellation"),
      ProposalDeclined: needs("constellation"),
      AttemptStarted: needs("constellation"),
      AttemptProgressed: needs("constellation"),
      AttemptClaimed: needs("constellation"),
      ClaimApproved: needs("constellation"),
      ClaimHandedUp: needs("constellation"),
      AttemptBlocked: needs("constellation"),
      AttemptUnblocked: needs("constellation"),
      AttemptNudged: needs("constellation"),
      AttemptAccepted: needs("constellation"),
      AttemptRejected: needs("constellation"),
      AttemptSettled: needs("constellation"),
      GatePromoted: needs("constellation"),
      // A Loop's notification is a tag older Clients can't decode.
      NotificationQueued: (e): Capability =>
        Predicate.isTagged(e.notification.item, "Loop") ? "constellation.loops" : "constellation",
      LeadNotified: needs("constellation"),
      OperatorMessageSent: (e): Capability =>
        Predicate.isTagged(e.target, "Navigator")
          ? "constellation.navigator-messages"
          : "constellation",
      OperatorMessageHeld: needs("constellation.held-messages"),
      OperatorMessageRouted: needs("constellation.held-messages"),
      OperatorMessageResolved: needs("constellation"),
      PeerMessage: needs("constellation"),
      LogbookNoted: needs("constellation.logbook"),
      NavigatorAttached: needs("constellation.navigator"),
      NavigatorReleased: needs("constellation.navigator"),
      NavigatorWatched: needs("constellation.navigator"),
      LeadProseChecked: needs("constellation.prose-checks"),
      QuestionEscalated: needs("constellation.navigator"),
      AttemptRecoveryContinued: needs("constellation"),
      LoopChecked: needs("constellation.loops"),
      LoopCheckStarted: needs("constellation.loops"),
      LoopCheckSpawned: needs("constellation.loops"),
      LoopCheckSettled: needs("constellation.loops"),
      LoopRoundStarted: needs("constellation.loops"),
      LoopExited: needs("constellation.loops"),
      LoopStopped: needs("constellation.loops"),
      LoopCapRaised: needs("constellation.loops"),
      LoopTightened: needs("constellation.loop-tighten"),
      LoopRecheckRequested: needs("constellation.loops"),
      LoopEnded: needs("constellation.loops"),
      LoopHandedUp: needs("constellation.loops"),
      ResourceDeclared: needs("host.resources"),
      ResourceRemoved: needs("host.resources"),
      ResourceLeaseCanceled: needs("host.resources"),
      ResourceLeaseQueued: needs("host.resources"),
      ResourceLeased: needs("host.resources"),
      ResourceReleased: needs("host.resources"),
      SessionChildStopChanged: needs("session.child-stop"),
      SessionBackgroundTasksChanged: needs("session.background-tasks"),
      SessionBackgroundCommandFailed: needs("session.background-command-failed"),
      InterruptRequested: needs("session.interrupt-requested"),
      InterruptUnconfirmed: needs("session.interrupt-requested"),
      SessionCompacted: needs("session.compaction"),
      SessionReplySuggested: needs("sessions.suggested-replies"),
      AsideAsked: needs("session.asides"),
      AsideAnswered: needs("session.asides"),
      AsideFailed: needs("session.asides"),
      AsideStopped: needs("session.asides"),
      AsideCleared: needs("session.asides"),
      SessionNotified: needs("session.notify"),
      SessionGrantRemembered: needs("session.grants"),
      SessionStartLimitChanged: needs("session.grants"),
      HostSessionStartLimitChanged: needs("session.grants"),
      SessionPinned: needs("session.pin"),
      SessionSeenChanged: needs("session.unseen"),
      SessionResumeAtResetChanged: needs("session.limited"),
      SessionSetupChanged: needs("workspace.setup"),
      TurnsAccepted: needs("session.accept"),
      TurnsReverted: needs("session.accept"),
      SessionPullRequestLinked: needs("session.accept"),
      ReviewCheckoutOpened: needs("review.checkouts"),
      ReviewCheckoutChanged: needs("review.checkouts"),
      ReviewCheckoutRemoved: needs("review.checkouts"),
      CommentAdded: needs("session.comments"),
      CommentEdited: needs("session.comments"),
      CommentResolved: needs("session.comments"),
      CommentReopened: needs("session.comments"),
      CommentOutdated: needs("session.comments"),
      TurnQueued: needs("session.queued-turns"),
      QueuedTurnEdited: needs("session.queued-turns"),
      QueuedTurnCancelled: needs("session.queued-turns"),
      ...eachScheduleEvent(needs("schedules")),
      ApprovalRequested: ({ request }) => approvalCapability(request.kind),
      ApprovalResolved: ({ decision }) =>
        Predicate.isTagged(decision, "Provided") ? "approval.secret" : null,
    },
    () => null
  );
