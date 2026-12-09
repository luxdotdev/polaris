/** The domain events the Session machine builds from a folded record. */
import {
  DomainEvent,
  type SessionId,
  type SessionState,
  type Turn,
  type TurnId,
} from "@polaris/protocol";
import { foldSession, patchTurn, type SessionRecord } from "../store/model.ts";

export const stateChanged = (
  sessionId: SessionId,
  state: SessionState,
  reason: string | null = null,
  resetsAt: string | null = null,
  resetSeat: string | null = null,
  fiveHourLimitAt?: string
): DomainEvent => {
  const base = { sessionId, state, reason };

  if (state !== "limited") return DomainEvent.cases.SessionStateChanged.make(base);
  const limited = { ...base, resetsAt, resetSeat };

  return DomainEvent.cases.SessionStateChanged.make(
    fiveHourLimitAt === undefined ? limited : { ...limited, fiveHourLimitAt }
  );
};

export const endTurn = (
  turn: Turn,
  status: "completed" | "interrupted" | "failed",
  endedAt: string,
  checkpoint: { readonly ref: string; readonly commit: string } | null = null
): DomainEvent =>
  DomainEvent.cases.TurnEnded.make({
    replyPreviewKnown: true,
    turn: patchTurn(
      turn,
      checkpoint === null
        ? { status, endedAt }
        : {
            status,
            endedAt,
            checkpointAfter: checkpoint.ref,
            checkpointAfterCommit: checkpoint.commit,
          }
    ),
  });

export const withdrawPending = (
  record: SessionRecord,
  withdrawnBy: "harness" | "daemon",
  reason: string,
  onlyTurn?: TurnId
): Array<DomainEvent> =>
  [...record.pending.values()].flatMap((request) =>
    onlyTurn === undefined || request.turnId === onlyTurn
      ? [
          DomainEvent.cases.ApprovalWithdrawn.make({
            sessionId: record.session.id,
            requestId: request.id,
            withdrawnBy,
            reason,
          }),
        ]
      : []
  );

export const RECOVERY_REASON = {
  restart: "The Daemon restarted",
  upgrade: "The Daemon is upgrading",
  // A forced Stop of another session restarted the Harness server they share.
  "harness-restart": "Its Harness server was restarted",
} as const;

/** What took a session's Harness away under it, for copy and reasons. */
export type StoppedFor = keyof typeof RECOVERY_REASON;

/** Dormant's reason once recovery found nothing in flight. */
export const RECOVERY_DORMANT: Record<StoppedFor, string> = {
  restart: "daemon-restart",
  upgrade: "daemon-upgrade",
  "harness-restart": "harness-restarted",
};

/** The event with its Turn as `record` folded it: with its user-Turn number and reply preview. */
const asFolded = (event: DomainEvent, record: SessionRecord | undefined): DomainEvent => {
  const folded = (turn: Turn) => record?.turns.find((t) => t.id === turn.id) ?? turn;

  return DomainEvent.matchOrElse(
    event,
    {
      TurnStarted: ({ turn }) => DomainEvent.cases.TurnStarted.make({ turn: folded(turn) }),
      TurnEnded: (ended) => {
        const turn = folded(ended.turn);

        const fields = { ...ended, turn };

        return DomainEvent.cases.TurnEnded.make(
          turn.replyPreview == null && record?.unpreviewedReply === turn.id
            ? { ...fields, replyWithoutPreview: true }
            : fields
        );
      },
    },
    () => event
  );
};

/** Events as the Session machine emits them, and the record they fold to. */
export interface FoldedEvents {
  readonly events: ReadonlyArray<DomainEvent>;
  readonly record: SessionRecord | undefined;
}

/** Fold `events` into `record` one by one; each Turn event carries what the fold derived for it. */
export const foldEach = (
  sessionId: SessionId,
  record: SessionRecord | undefined,
  events: ReadonlyArray<DomainEvent>
): FoldedEvents => {
  let next = record;

  const stamped = events.map((event) => {
    next = foldSession(sessionId, next, [event], "");

    return asFolded(event, next);
  });

  return { events: stamped, record: next };
};
