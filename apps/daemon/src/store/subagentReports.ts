import { CommandId, SessionId, Turn, TurnTrigger } from "@polaris/protocol";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { storeError } from "./errors.ts";
import { json } from "./json.ts";
import { FOREGROUND_REPORT_PREFIX } from "./receiptNamespace.ts";

export const SUBAGENT_BATCH_COUNT = 32;

export const foregroundReportReceipt = (turnId: Turn["id"]) =>
  CommandId.make(`${FOREGROUND_REPORT_PREFIX}${turnId}`);

export const createSubagentReports = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS subagent_reports (
      turn_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      parent_session_id TEXT NOT NULL,
      ended_sequence INTEGER NOT NULL,
      delivered INTEGER NOT NULL DEFAULT 0
    )`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS subagent_reports_pending ON subagent_reports (parent_session_id, ended_sequence)
    WHERE delivered = 0`;
});

/** The child Turn's end is the outbox entry; the parent's trigger is its background receipt. */
export const queueSubagentReport = (
  sql: SqlClient.SqlClient,
  turn: Turn,
  parentId: SessionId,
  sequence: number
) => sql`
  INSERT INTO subagent_reports (turn_id, session_id, parent_session_id, ended_sequence)
  VALUES (${turn.id}, ${turn.sessionId}, ${parentId}, ${sequence})
  ON CONFLICT (turn_id) DO UPDATE SET ended_sequence = excluded.ended_sequence
  WHERE delivered = 0`;

export const receiptSubagentReports = (sql: SqlClient.SqlClient, turn: Turn) =>
  turn.trigger != null && TurnTrigger.guards.SubagentsReported(turn.trigger)
    ? sql`
        UPDATE subagent_reports SET delivered = 1
        WHERE parent_session_id = ${turn.sessionId}
          AND turn_id IN ${sql.in(turn.trigger.reports.map(({ turnId }) => turnId))}`
    : Effect.void;

export const retireSubagentReports = (sql: SqlClient.SqlClient, parentId: SessionId) => sql`
  DELETE FROM subagent_reports WHERE parent_session_id = ${parentId} AND delivered = 0`;

const TurnJson = json(Turn);

export const subagentReportReads = (sql: SqlClient.SqlClient) => {
  const pending = sql`
    FROM subagent_reports r
    JOIN turns t ON t.id = r.turn_id
    JOIN sessions s ON s.id = r.session_id
    LEFT JOIN command_receipts c ON c.command_id = ${FOREGROUND_REPORT_PREFIX} || r.turn_id
    WHERE r.delivered = 0 AND t.status != 'working' AND c.command_id IS NULL
      AND (t.status != 'interrupted' OR s.state != 'limited')`;

  return {
    parents: sql<{
      parent_session_id: string;
    }>`SELECT DISTINCT r.parent_session_id ${pending}`.pipe(
      Effect.map((rows) => rows.map((row) => SessionId.make(row.parent_session_id))),
      Effect.mapError(storeError("read pending report parents"))
    ),
    pending: (sessionId: SessionId) =>
      sql<{ data: string; ended_sequence: number }>`
      SELECT t.data, r.ended_sequence ${pending}
      AND r.parent_session_id = ${sessionId} ORDER BY r.ended_sequence LIMIT ${SUBAGENT_BATCH_COUNT}`.pipe(
        Effect.map((rows) =>
          rows.map((row) => ({ turn: TurnJson.decode(row.data), sequence: row.ended_sequence }))
        ),
        Effect.mapError(storeError("read pending Subagent reports"))
      ),
  };
};
