/** Why a Turn failed, recorded with it (ENG-1154). */
import { DomainEvent, type SessionId, type Turn, TurnItem } from "@polaris/protocol";

/** The fallback when nothing said why a Turn failed. */
export const TURN_FAILED = "The Turn failed";

/**
 * The Daemon-recorded Error item a Failed Turn ends with when its Harness recorded none
 * (ENG-1154), so every Failed Turn says why. Ordered before the Turn's end.
 */
export const failureItem = (
  sessionId: SessionId,
  turn: Turn,
  reason: string | null,
  recorded = false
): Array<DomainEvent> =>
  recorded
    ? []
    : [
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.Error.make({
            id: `failure:${turn.id}`,
            message: reason ?? TURN_FAILED,
          }),
        }),
      ];

/** The state a Turn's end leaves when it leaves Working: Idle, Failed, or Limited at a usage limit. */
export const turnEndState = (event: {
  readonly status: "completed" | "interrupted" | "failed";
  readonly error: string | null;
  readonly limit?: {
    readonly resetsAt: string | null;
    readonly resetSeat?: string | null;
    readonly fiveHourLimitAt?: string;
  } | null;
}) => {
  if (event.status !== "failed") return { state: "idle" } as const;

  const reason = event.error ?? TURN_FAILED;

  return event.limit == null
    ? ({ state: "failed", reason } as const)
    : ({ state: "limited", reason, ...event.limit } as const);
};
