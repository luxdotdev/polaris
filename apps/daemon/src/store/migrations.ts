/**
 * Schema of the Daemon's SQLite database (`~/.polaris/state.sqlite`).
 *
 * `events` is the source of truth: a global, gapless `sequence` per Host.
 * Projections and command receipts commit with their events. Durable local metadata
 * such as read positions and private memory fences is not a projection.
 *
 * Projection rows keep the encoded domain object as JSON next to the columns
 * we filter on, so the read model loads without re-deriving it from events.
 */
import { SqliteMigrator } from "@effect/sql-sqlite-bun";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { backfillTurnFields } from "./turnFields.backfill.ts";
import { backfillUserTurns, rebuildUserTurnNumbers } from "./userTurns.backfill.ts";
import { addProvisionalSubagentReceipts, createSubagentReports } from "./subagentReports.ts";
import { createSchedulesTable } from "../schedules/rows.ts";

const init = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE events (
      sequence INTEGER PRIMARY KEY,
      stream_kind TEXT NOT NULL CHECK (stream_kind IN ('host', 'session')),
      session_id TEXT,
      event_type TEXT NOT NULL,
      command_id TEXT,
      occurred_at TEXT NOT NULL,
      payload TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX events_session ON events (session_id, sequence)`;
  yield* sql`
    CREATE TABLE command_receipts (
      command_id TEXT PRIMARY KEY,
      sequence INTEGER,
      rejection TEXT,
      recorded_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE workspaces (
      id TEXT PRIMARY KEY,
      path TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE worktrees (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      state TEXT NOT NULL,
      title_locked INTEGER NOT NULL DEFAULT 0,
      data TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE turns (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      turn_index INTEGER NOT NULL,
      status TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX turns_session ON turns (session_id, turn_index)`;
  yield* sql`
    CREATE TABLE turn_items (
      sequence INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX turn_items_turn ON turn_items (turn_id, sequence)`;
  yield* sql`
    CREATE TABLE pending_approvals (
      request_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `;
});

/** Subagents (ENG-204): their records, and which items are theirs. */
const subagents = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE turn_items ADD COLUMN subagent_id TEXT`;
  yield* sql`
    CREATE TABLE subagents (
      id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      status TEXT NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (session_id, id)
    )
  `;
  yield* sql`CREATE INDEX subagents_turn ON subagents (turn_id)`;
});

/** Review (M2): open Review Checkouts, Risk Summaries and Verdicts (`review.ts`). */
const review = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE review_checkouts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE risk_summaries (
      id TEXT PRIMARY KEY,
      repo TEXT NOT NULL,
      merge_base TEXT NOT NULL,
      head TEXT NOT NULL,
      since TEXT,
      started_sequence INTEGER NOT NULL,
      data TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX risk_summaries_key ON risk_summaries (repo, merge_base, head)`;
  yield* sql`
    CREATE TABLE verdicts (
      id TEXT PRIMARY KEY,
      repo TEXT NOT NULL,
      summary_id TEXT NOT NULL,
      identity TEXT NOT NULL,
      recorded_sequence INTEGER NOT NULL,
      data TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX verdicts_repo ON verdicts (repo, recorded_sequence)`;
  yield* sql`CREATE INDEX verdicts_summary ON verdicts (summary_id)`;
  yield* sql`CREATE INDEX verdicts_identity ON verdicts (identity)`;
});

const constellations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE events ADD COLUMN constellation_id TEXT`;
  yield* sql`UPDATE events SET constellation_id = json_extract(payload, '$.constellationId') WHERE json_type(payload, '$.constellationId') = 'text'`;
  yield* sql`CREATE INDEX events_constellation ON events (constellation_id, sequence)`;
});

/**
 * Continuity (`continuity.ts`): read positions and drafts, outside the event log. Sessions
 * already logged start read through their last ended Turn, so an upgrade marks nothing unread.
 */
const continuity = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE session_reads (
      session_id TEXT PRIMARY KEY,
      turn_id TEXT NOT NULL,
      turn_index INTEGER NOT NULL,
      at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE session_drafts (
      session_id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      revision INTEGER NOT NULL,
      at TEXT NOT NULL
    )
  `;
  yield* sql`
    INSERT INTO session_reads (session_id, turn_id, turn_index, at)
    SELECT session_id, id, turn_index, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM turns AS t
    WHERE status != 'working' AND turn_index = (
      SELECT MAX(turn_index) FROM turns WHERE session_id = t.session_id AND status != 'working'
    )
  `;
});

/**
 * Indexes for the log reads of a start and of the pruning sweep (ENG-900): events by type, and
 * the Constellation fold's rows. `events_graph` only serves a query with this same WHERE.
 */
const eventTypeIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // IF NOT EXISTS: the tests that rewind the migrator run this on a database that has both.
  yield* sql`CREATE INDEX IF NOT EXISTS events_type ON events (event_type, sequence)`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS events_graph ON events (sequence)
    WHERE constellation_id IS NOT NULL OR event_type = 'WorkspaceRemoved'
  `;
});

/**
 * Origins (ADR 0111): what each Turn wrote, by line hash. `origin_turns` marks the Turns already
 * fingerprinted, so the backfill (`origins/service.ts`) never repeats one; `origin_state` its end.
 */
const origins = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // IF NOT EXISTS: the tests that rewind the migrator run this on a database that has these.
  yield* sql`
    CREATE TABLE IF NOT EXISTS origin_fingerprints (
      repo_key TEXT NOT NULL,
      line_hash TEXT NOT NULL,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      path TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (repo_key, line_hash, path, session_id, turn_id)
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS origin_fingerprints_session ON origin_fingerprints (session_id)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS origin_turns (
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      fingerprints INTEGER NOT NULL,
      PRIMARY KEY (session_id, turn_id)
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE TABLE IF NOT EXISTS origin_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
});

/** Comments (ADR 0113): each one as its session's events last folded it. */
const comments = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      added INTEGER NOT NULL,
      data TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS comments_session ON comments (session_id, added)`;
});

/** Queued Turns (ENG-941): each session's queue as its events last folded it. */
const queuedTurns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS queued_turns (
      session_id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    )
  `;
});

/** Vulnerabilities and Sweeps (ADR 0123): each record as its Workspace's events last folded it. */
const vulnerabilities = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS vulnerabilities (
      workspace_id TEXT NOT NULL,
      id TEXT NOT NULL,
      number INTEGER NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (workspace_id, id)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS sweeps (
      workspace_id TEXT NOT NULL,
      id TEXT NOT NULL,
      number INTEGER NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (workspace_id, id)
    ) WITHOUT ROWID
  `;
});

const privateMemory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS private_memory_exposures (session_id TEXT PRIMARY KEY) WITHOUT ROWID`;
});

/** Unseen (ADR 0140): sessions logged before it start seen. Safe to run again. */
const unseen = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`SELECT name FROM pragma_table_info('sessions')`;

  if (columns.some((column) => column.name === "unseen_since")) return;
  yield* sql`ALTER TABLE sessions ADD COLUMN unseen_since TEXT`;
});

const pendingApprovalsBySession = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const [requestId] = yield* sql<{ pk: number }>`
    SELECT pk FROM pragma_table_info('pending_approvals') WHERE name = 'request_id'`;

  if (requestId?.pk === 2) return;

  yield* sql`
    CREATE TABLE pending_approvals_rekeyed (
      session_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (session_id, request_id)
    )
  `;
  yield* sql`
    INSERT INTO pending_approvals_rekeyed (session_id, request_id, data)
    SELECT session_id, request_id, data FROM pending_approvals ORDER BY rowid
  `;
  yield* sql`DROP TABLE pending_approvals`;
  yield* sql`ALTER TABLE pending_approvals_rekeyed RENAME TO pending_approvals`;
});

export const migrations = SqliteMigrator.fromRecord({
  "0001_event_store": init,
  "0002_subagents": subagents,
  "0003_review": review,
  "0004_constellations": constellations,
  /** `session.user-turns`: the user-Turn numbers and reply previews of Turns already logged. */
  "0005_user_turns": backfillUserTurns,
  "0006_continuity": continuity,
  /** `Turn.checkpointAfterCommit` and `AgentSession.acceptedThroughUserTurn` for logged sessions. */
  "0007_turn_fields": backfillTurnFields,
  "0008_event_type_indexes": eventTypeIndexes,
  "0009_origins": origins,
  "0010_comments": comments,
  "0011_queued_turns": queuedTurns,
  "0012_vulnerabilities": vulnerabilities,
  "0013_private_memory": privateMemory,
  "0014_unseen": unseen,
  "0015_polaris_subagent_reports": createSubagentReports,
  "0016_provisional_subagent_receipts": addProvisionalSubagentReceipts,
  "0017_pending_approvals_by_session": pendingApprovalsBySession,
  "0018_schedules": Effect.flatMap(SqlClient.SqlClient, createSchedulesTable),
  "0019_user_turn_numbering": rebuildUserTurnNumbers,
});

export const MigrationsLayer = SqliteMigrator.layer({ loader: migrations });
