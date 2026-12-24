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
      TaskCanceled: ({ by }) => by === "user",
      AttemptStarted: ({ by }) => by === "user",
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
      TaskCanceled: ({ by }) => by === "lead",
      AttemptStarted: ({ by }) => by === "lead",
      AttemptAccepted: ({ by }) => by === "lead",
      AttemptRejected: ({ by }) => by === "lead",
      LogbookNoted: ({ author }) => author === "lead",
      OperatorMessageSent: ({ by }) => by === "lead",
    },
    () => false
  );

export const leadTurnContent = (
  { turn, replyPreviewKnown, replyWithoutPreview }: typeof DomainEvent.cases.TurnEnded.Type,
  news: boolean,
  selfCausedKickoff = false
) => {
  if (replyPreviewKnown !== true || turn.status !== "completed" || news)
    return { routine: "ceiling", ifReadable: null } as const;

  const content =
    selfCausedKickoff || turn.trigger != null || turn.idleCompaction === true ? "rider" : "ceiling";

  if (turn.replyPreview != null) return { routine: content, ifReadable: null };

  return { routine: "empty", ifReadable: replyWithoutPreview === true ? content : null } as const;
};

export const HARNESS_QUESTION_NOTE =
  "The Lead is waiting on its Harness's own question. The user got no notification, and only the user can answer it, in the Lead's transcript. Use `message_user` (kind `decision`) to send the user there; a message to the Lead arrives only after its Turn.";

/** The same, told late: the Navigator was away, so Polaris notified the user (ENG-1778). */
export const HARNESS_QUESTION_AWAY_NOTE =
  "The Lead is waiting on its Harness's own question. You were away, so Polaris notified the user. Only the user can answer it, in the Lead's transcript; a message to the Lead arrives only after its Turn.";

/** Keep the end of a long reply, even if a reference or log occupies its first page. */
export const watchMessageExcerpt = (text: string) =>
  text.length <= 4_000 ? text : `${text.slice(0, 1_997)}…\n\n${text.slice(-2_000)}`;
