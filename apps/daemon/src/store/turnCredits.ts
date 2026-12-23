/**
 * What co-author trailers read of a session (ENG-1328): each Turn's Comments and who sent it,
 * without decoding a Turn or an event. Turn starts wait on these reads.
 */
import { Actor, CommentId, type SessionId, TurnId } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import type { ServiceError } from "../services.ts";
import { storeRead } from "./errors.ts";
import { json } from "./json.ts";

const ActorJson = json(Actor);

const CommentIdsJson = json(Schema.Array(CommentId));

export interface CreditedTurn {
  readonly id: TurnId;
  readonly commentIds: ReadonlyArray<CommentId>;
}

export interface TurnCreditReads {
  /** All of a session's Turns, ordered by index. */
  readonly turns: (
    sessionId: SessionId
  ) => Effect.Effect<ReadonlyArray<CreditedTurn>, ServiceError>;
  /** Each Turn's Actor from its last `TurnStarted` through `upTo` that names one. */
  readonly senders: (
    sessionId: SessionId,
    upTo: number
  ) => Effect.Effect<ReadonlyMap<TurnId, Actor>, ServiceError>;
}

/**
 * The session's `TurnStarted` rows. Two covering index ranges are intersected before a payload is
 * read: with a plain WHERE, SQLite reads every Turn of the Host (`turnCredits.test.ts` checks the plan).
 */
export const turnSenderRows = (sql: SqlClient.SqlClient, sessionId: SessionId, upTo: number) =>
  sql<{ turn_id: string; actor: string }>`
    SELECT json_extract(payload, '$.turn.id') AS turn_id, json_extract(payload, '$.actor') AS actor
    FROM events
    WHERE sequence IN (
        SELECT sequence FROM events WHERE session_id = ${sessionId}
        INTERSECT
        SELECT sequence FROM events WHERE event_type = 'TurnStarted'
          AND sequence >= (SELECT MIN(sequence) FROM events WHERE session_id = ${sessionId})
      )
      AND sequence <= ${upTo}
      AND json_type(payload, '$.actor') = 'object'
    ORDER BY sequence`;

export const creditReads = (sql: SqlClient.SqlClient): TurnCreditReads => ({
  turns: (sessionId) =>
    sql<{ id: string; comment_ids: string | null }>`
      SELECT id, json_extract(data, '$.commentIds') AS comment_ids FROM turns
      WHERE session_id = ${sessionId} ORDER BY turn_index`.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          id: TurnId.make(row.id),
          commentIds: row.comment_ids === null ? [] : CommentIdsJson.decode(row.comment_ids),
        }))
      ),
      storeRead("read a session's Turn Comments", "EventStore.credits.turns")
    ),
  senders: (sessionId, upTo) =>
    turnSenderRows(sql, sessionId, upTo).pipe(
      Effect.map((rows) => {
        // Few people send a session's Turns, so each distinct Actor is decoded once.
        const decoded = new Map<string, Actor>();

        return new Map(
          rows.map((row) => {
            const actor = decoded.get(row.actor) ?? ActorJson.decode(row.actor);
            decoded.set(row.actor, actor);

            return [TurnId.make(row.turn_id), actor];
          })
        );
      }),
      storeRead("read a session's Turn senders", "EventStore.credits.senders")
    ),
});
