import {
  ConstellationEvent,
  type DomainEvent,
  MessageTarget,
  NotificationItem,
} from "@polaris/protocol";

/** Changes that can make a Lead Turn's routine digest worth delivering. */
export const isWatchNews = (event: ConstellationEvent): boolean =>
  ConstellationEvent.matchOrElse(
    event,
    {
      AttemptRejected: ({ by }) => by !== "lead",
      LogbookNoted: ({ author }) => author !== "lead",
      OperatorMessageSent: ({ by, target }) =>
        by === "user" || (by === "navigator" && !MessageTarget.guards.Lead(target)),
      NotificationQueued: ({ notification }) => NotificationItem.guards.Question(notification.item),
      TaskDeclared: ({ by }) => by === "user",
      TaskEdited: ({ by }) => by === "user",
      AttemptAccepted: ({ by }) => by === "user",
      AttemptBlocked: () => true,
      AttemptClaimed: () => true,
      AttemptFresh: () => true,
      AttemptInterrupted: () => true,
      AttemptProgressed: () => true,
      AttemptSettled: () => true,
      AttemptStale: () => true,
      ClaimApproved: () => true,
      ConstellationStateChanged: () => true,
      InspectionRecorded: () => true,
      LoopRoundStarted: () => true,
      LoopExited: () => true,
      PeerMessage: () => true,
      TaskProposed: () => true,
    },
    () => false
  );

/** Self-authored graph activity on the kickoff does not turn its status reply into news. */
export const isLeadKickoffAction = (event: ConstellationEvent): boolean =>
  ConstellationEvent.matchOrElse(
    event,
    {
      TaskDeclared: ({ by }) => by === "lead",
      TaskEdited: ({ by }) => by === "lead",
      AttemptAccepted: ({ by }) => by === "lead",
      AttemptRejected: ({ by }) => by === "lead",
      LogbookNoted: ({ author }) => author === "lead",
      OperatorMessageSent: ({ by }) => by === "lead",
    },
    () => false
  );

export const leadTurnContent = (
  { turn, replyPreviewKnown }: typeof DomainEvent.cases.TurnEnded.Type,
  news: boolean,
  selfCausedKickoff = false
) => {
  if (replyPreviewKnown !== true || turn.status !== "completed" || news) return "ceiling";

  if (turn.replyPreview == null) return "empty";

  return selfCausedKickoff || turn.trigger != null || turn.idleCompaction === true
    ? "rider"
    : "ceiling";
};
