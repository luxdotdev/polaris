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

export const leadTurnContent = (
  { turn, replyPreviewKnown }: typeof DomainEvent.cases.TurnEnded.Type,
  news: boolean
) => {
  if (replyPreviewKnown !== true || turn.status !== "completed" || news) return "ceiling";

  if (turn.replyPreview == null) return "empty";

  return turn.trigger != null || turn.idleCompaction === true ? "rider" : "ceiling";
};
