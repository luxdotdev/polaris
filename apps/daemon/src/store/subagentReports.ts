import { type DomainEvent, SessionId, Turn, TurnItem, TurnTrigger } from "@polaris/protocol";
import { createHash } from "node:crypto";
import { Effect, Option, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { framedCallTexts } from "../cli/mcpGateway/callFrames.ts";
import { GATEWAY_NAME, GATEWAY_TOOLS, parseTarget } from "../cli/mcpGateway/file.ts";
import { storeError } from "./errors.ts";
import { json } from "./json.ts";

export const SUBAGENT_BATCH_COUNT = 32;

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

export const addProvisionalSubagentReceipts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const columns = yield* sql<{
    name: string;
  }>`SELECT name FROM pragma_table_info('subagent_reports')`;

  if (columns.some(({ name }) => name === "foreground_turn_id")) return;
  yield* sql`ALTER TABLE subagent_reports ADD COLUMN foreground_turn_id TEXT`;
  yield* sql`ALTER TABLE subagent_reports ADD COLUMN foreground_digest TEXT`;
  yield* sql`ALTER TABLE subagent_reports ADD COLUMN foreground_length INTEGER`;
});

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

const decodeJson = Schema.decodeUnknownOption(Schema.Json);

const jsonArray = Schema.is(Schema.Array(Schema.Json));

const jsonRecord = Schema.is(Schema.Record(Schema.String, Schema.Json));

const outputTexts = (value: Schema.Json, depth = 0): ReadonlyArray<string> => {
  if (Predicate.isString(value)) return [value];

  if (depth >= 4) return [];

  if (jsonArray(value)) return value.flatMap((part) => outputTexts(part, depth + 1));

  return jsonRecord(value)
    ? Object.entries(value).flatMap(([key, part]) =>
        foregroundOutputFields.has(key) ? outputTexts(part, depth + 1) : []
      )
    : [];
};

const foregroundOutputFields = new Set(["content", "result", "text", "output"]);

const reportToolNames = new Set([
  "subagent",
  "polaris: subagent",
  "polaris-subagent: subagent",
  "polaris_subagent",
  "mcp_polaris_subagent",
  "mcp__polaris__subagent",
]);

const gatewayCallName = `mcp_${GATEWAY_NAME}_${GATEWAY_TOOLS.call}`;

const isReportTarget = (server: string, tool: string) =>
  tool === "subagent" && /^polaris(?:_\d+)?$/.test(server);

type ToolCall = Extract<TurnItem, { _tag: "ToolCall" }>;

const reportToolKind = ({ mcp, name, title }: ToolCall) => {
  if (mcp != null) {
    if (mcp.server === GATEWAY_NAME && mcp.tool === GATEWAY_TOOLS.call) return "gateway";

    return isReportTarget(mcp.server, mcp.tool) ? "direct" : null;
  }

  if (name === gatewayCallName || title === `Run ${gatewayCallName}`) return "gateway";

  return reportToolNames.has(name) || (title != null && reportToolNames.has(title))
    ? "direct"
    : null;
};

const decodeGatewayCalls = Schema.decodeUnknownOption(
  Schema.Struct({ calls: Schema.NonEmptyArray(Schema.Struct({ tool: Schema.String })) })
);

const gatewayReportTexts = (item: ToolCall, texts: ReadonlyArray<string>) => {
  const args = decodeGatewayCalls(item.input);

  if (Option.isNone(args)) return [];
  const tools = args.value.calls.map(({ tool }) => tool);

  return framedCallTexts(tools, texts).flatMap((frame, index) => {
    const target = parseTarget(tools[index]!);

    return target !== null && isReportTarget(target.server, target.tool) ? frame : [];
  });
};

const matches = (text: string, length: number, expected: string) => {
  // A partial success puts a `Started:` line before the foreground text and findings after it.
  const start = text.startsWith("Started: ") ? text.indexOf("\n") + 1 : 0;
  const body = text.slice(start, start + length);

  return body.length === length && digest(body) === expected;
};

export const confirmForegroundReports = (
  sql: SqlClient.SqlClient,
  { item, sessionId, turnId, subagentId }: Extract<DomainEvent, { _tag: "TurnItemCompleted" }>
) => {
  if (
    subagentId !== null ||
    !TurnItem.guards.ToolCall(item) ||
    (item.status !== "completed" && item.status !== "failed")
  )
    return Effect.void;

  const kind = reportToolKind(item);

  if (kind === null) return Effect.void;
  const parsed = decodeJson(item.output);

  if (Option.isNone(parsed)) return Effect.void;
  const output = outputTexts(parsed.value);
  const texts = kind === "direct" ? output : gatewayReportTexts(item, output);

  if (texts.length === 0) return Effect.void;

  return Effect.gen(function* () {
    const rows = yield* sql<{
      turn_id: string;
      foreground_length: number;
      foreground_digest: string;
    }>`
      SELECT turn_id, foreground_length, foreground_digest FROM subagent_reports
      WHERE parent_session_id = ${sessionId} AND delivered = 0 AND foreground_turn_id = ${turnId}`;

    const confirmed = rows.filter(({ foreground_length, foreground_digest }) =>
      texts.some((text) => matches(text, foreground_length, foreground_digest))
    );

    if (confirmed.length > 0)
      yield* sql`
      UPDATE subagent_reports SET delivered = 1, foreground_turn_id = NULL,
        foreground_digest = NULL, foreground_length = NULL
      WHERE turn_id IN ${sql.in(confirmed.map(({ turn_id }) => turn_id))}`;
  });
};

export const releaseForegroundReports = (sql: SqlClient.SqlClient, turn: Turn) => sql`
  UPDATE subagent_reports SET foreground_turn_id = NULL, foreground_digest = NULL,
    foreground_length = NULL
  WHERE parent_session_id = ${turn.sessionId} AND delivered = 0 AND foreground_turn_id = ${turn.id}`;

/** The child Turn's end is the outbox entry; the parent's trigger is its background receipt. */
export const queueSubagentReport = (
  sql: SqlClient.SqlClient,
  turn: Turn,
  parentId: SessionId,
  sequence: number
) => sql`
  INSERT INTO subagent_reports (turn_id, session_id, parent_session_id, ended_sequence)
  VALUES (${turn.id}, ${turn.sessionId}, ${parentId}, ${sequence})
  ON CONFLICT (turn_id) DO UPDATE SET ended_sequence = excluded.ended_sequence,
    foreground_turn_id = NULL, foreground_digest = NULL, foreground_length = NULL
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
    WHERE r.delivered = 0 AND t.status != 'working'
      AND (t.status != 'interrupted' OR s.state != 'limited')`;

  return {
    reserveForeground: (
      parentId: SessionId,
      parentTurnId: Turn["id"],
      reports: ReadonlyArray<Turn>,
      text: string
    ) =>
      sql`
        UPDATE subagent_reports SET foreground_turn_id = ${parentTurnId},
          foreground_digest = ${digest(text)}, foreground_length = ${text.length}
        WHERE parent_session_id = ${parentId} AND delivered = 0
          AND EXISTS (SELECT 1 FROM turns p WHERE p.id = ${parentTurnId} AND p.session_id = ${parentId}
            AND p.status = 'working' AND json_extract(p.data, '$.interruptRequestedAt') IS NULL)
          AND turn_id IN (
            SELECT t.id FROM json_each(${JSON.stringify(reports.map(({ id, endedAt }) => ({ id, endedAt })))}) e
            JOIN turns t ON t.id = json_extract(e.value, '$.id')
            WHERE t.status != 'working' AND json_extract(t.data, '$.endedAt') = json_extract(e.value, '$.endedAt')
          )`.pipe(
        Effect.asVoid,
        Effect.mapError(storeError("reserve foreground Subagent reports"))
      ),
    hasHarnessOutput: (turnId: Turn["id"], upTo: number) =>
      sql`SELECT 1 FROM turn_items WHERE turn_id = ${turnId} AND sequence <= ${upTo}
          AND json_extract(data, '$._tag') != 'Error' LIMIT 1`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(storeError("read Subagent report Turn delivery"))
      ),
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
