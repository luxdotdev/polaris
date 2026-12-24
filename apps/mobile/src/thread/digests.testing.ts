/** Digests over the paper constellation: C3's claim settled, then B3 blocked on A3. */
import {
  AttemptId,
  ConstellationDigest,
  ConstellationNotification,
  NotificationItem,
  Revision,
  SessionId,
  StallAudit,
  TaskId,
  TurnId,
} from "@polaris/protocol";

export const settledC3 = new ConstellationNotification({
  id: "n1",
  item: NotificationItem.cases.Settled.make({
    attemptId: AttemptId.make("C3-a1"),
    state: "review",
  }),
  queuedAt: "2026-12-15T11:40:00.000Z",
});

export const blockedB3 = new ConstellationNotification({
  id: "n2",
  item: NotificationItem.cases.Blocked.make({
    taskId: TaskId.make("B3"),
    attemptId: AttemptId.make("B3-a2"),
    on: [TaskId.make("A3")],
    reason: "Needs the host list contract",
  }),
  queuedAt: "2026-12-15T11:50:00.000Z",
});

export const digestOf = (
  turnId: string,
  items: ReadonlyArray<ConstellationNotification>,
  steered = false,
  audit: StallAudit | null = null
) =>
  new ConstellationDigest({
    turnId: TurnId.make(turnId),
    leadSessionId: SessionId.make("lead"),
    revision: Revision.make(10),
    at: "2026-12-15T11:41:00.000Z",
    items,
    steered,
    audit,
  });
