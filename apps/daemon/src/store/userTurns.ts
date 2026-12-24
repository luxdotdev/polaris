/**
 * User Turns (capability `session.user-turns`): how the fold numbers a session's Turns as the
 * user sees them, and which items give a Turn its reply preview. The SQL backfill shares it.
 */
import type { CurrentUserTurn, DomainEvent, Turn, TurnId } from "@polaris/protocol";
import { Predicate } from "effect";

/**
 * A continuation stays in the current user Turn. The first Turn always opens a group.
 */
export const userTurnAfter = (
  current: CurrentUserTurn | null,
  turn: { readonly id: TurnId; readonly startedAt: string; readonly continued: boolean }
): CurrentUserTurn =>
  current !== null && turn.continued
    ? current
    : { turnId: turn.id, number: (current?.number ?? 0) + 1, startedAt: turn.startedAt };

/** A Turn's number as the user sees it: one the Harness started keeps the number before it. */
export const userTurnNumber = (turn: Pick<Turn, "index" | "userTurnNumber">): number =>
  turn.userTurnNumber ?? turn.index + 1;

type ItemCompleted = Extract<DomainEvent, { readonly _tag: "TurnItemCompleted" }>;

/** The reply text a completed item gives its Turn: the Turn's own assistant message's. */
export const replyText = (event: ItemCompleted): string | null =>
  event.subagentId === null &&
  Predicate.isTagged(event.item, "AssistantMessage") &&
  event.item.folded !== true
    ? event.item.text
    : null;
