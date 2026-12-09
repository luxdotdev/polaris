/**
 * Read-only, WAL-safe historic readers for `state.sqlite` and `usage.sqlite` (ADR 0142, ENG-1383, ENG-1393).
 * Streams events in bounded keyset batches through the same pure rollup fold as live collection,
 * without ever opening the live store's write path.
 */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CommandId,
  EventEnvelope,
  Sequence,
  SessionId,
  TokenCounts,
  UsageBucket,
  type DomainEvent,
} from "@polaris/protocol";
import type { HourlyTelemetryReport, UtcHour } from "@polaris/telemetry/report";
import { EventJson } from "../../store/eventJson.ts";
import { foldEvents } from "./fold.ts";
import {
  ROLLUP_EVENT_TYPES,
  ROLLUP_METADATA_EVENT_TYPES,
  type ReportMetadata,
  type RollupOptions,
} from "./types.ts";

const DEFAULT_BATCH_SIZE = 1_000;

const TURN_LOOKBACK_MS = 2 * 60 * 60 * 1_000;

interface RawEventRow {
  readonly sequence: number;
  readonly occurred_at: string;
  readonly command_id: string | null;
  readonly payload: string;
}

interface RawUsageRow {
  readonly hour: number;
  readonly harness: string;
  readonly model: string;
  readonly session_id: string;
  readonly input: number;
  readonly cache_read: number;
  readonly cache_write: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cache_write_1h: number;
}

/** Options for streaming committed events from a read-only `state.sqlite`. */
export interface StateSqliteReadOptions {
  /** Maximum rows fetched per keyset query (default `1000`). */
  readonly batchSize?: number;
  /** Optional UTC hour lower bound; metadata events before it still stream so sessions resolve. */
  readonly sinceHour?: UtcHour;
  /** Optional exclusive UTC hour upper bound. */
  readonly untilHour?: UtcHour;
}

/** Options for folding a read-only `state.sqlite` (and optional `usage.sqlite`) into Reports. */
export interface FoldStateSqliteOptions extends RollupOptions {
  /** Maximum rows fetched per keyset batch (default `1000`). */
  readonly batchSize?: number;
  /** Optional path to `usage.sqlite` opened read-only to overlay full token breakdowns. */
  readonly usageDbPath?: string;
}

const sqlStringList = (values: ReadonlyArray<string>): string =>
  values.map((v) => `'${v.replaceAll("'", "''")}'`).join(", ");

const ROLLUP_TYPES_SQL = sqlStringList(ROLLUP_EVENT_TYPES);

const METADATA_TYPES_SQL = sqlStringList(ROLLUP_METADATA_EVENT_TYPES);

const NON_METADATA_TYPES_SQL = sqlStringList(
  ROLLUP_EVENT_TYPES.filter(
    (tag): tag is DomainEvent["_tag"] => !ROLLUP_METADATA_EVENT_TYPES.includes(tag)
  )
);

const RELEVANT_TURN_ITEM_SQL = `(event_type != 'TurnItemCompleted' OR instr(payload, '"stats":{') > 0 OR instr(payload, '"visualize"') > 0 OR instr(payload, '"computerUse":{') > 0)`;

const openReadOnlyDb = (dbPath: string): Database => {
  const db = new Database(dbPath, { readonly: true });

  try {
    db.run("PRAGMA query_only = ON");
    db.run("PRAGMA busy_timeout = 5000");
    // Probe header readability so WAL-mode snapshots without -wal/-shm trigger the fallback here.
    db.query("SELECT 1 FROM sqlite_master LIMIT 1").get();

    return db;
  } catch (error) {
    db.close();

    // WAL-mode backups and cleanly closed DBs lack -shm; mode=ro cannot create -shm without immutable=1.
    if (!existsSync(`${dbPath}-wal`) && !existsSync(`${dbPath}-shm`)) {
      const uri = `${pathToFileURL(resolve(dbPath)).href}?mode=ro&immutable=1`;
      const immutableDb = new Database(uri, { readonly: true });

      immutableDb.run("PRAGMA query_only = ON");
      immutableDb.run("PRAGMA busy_timeout = 5000");

      return immutableDb;
    }

    throw error;
  }
};

const decodeRow = (row: RawEventRow): EventEnvelope =>
  new EventEnvelope({
    sequence: Sequence.make(row.sequence),
    occurredAt: row.occurred_at,
    commandId: row.command_id === null ? null : CommandId.make(row.command_id),
    event: EventJson.decode(row.payload),
  });

const buildEventsSql = (hasSince: boolean, hasUntil: boolean): string => {
  const upperClause = hasUntil ? " AND occurred_at < $until" : "";

  if (!hasSince) {
    return `
      SELECT sequence, occurred_at, command_id, payload
      FROM events
      WHERE sequence > $after
        AND event_type IN (${ROLLUP_TYPES_SQL})
        AND ${RELEVANT_TURN_ITEM_SQL}${upperClause}
      ORDER BY sequence ASC
      LIMIT $limit
    `;
  }

  return `
    SELECT sequence, occurred_at, command_id, payload
    FROM events
    WHERE sequence > $after
      AND (
        event_type IN (${METADATA_TYPES_SQL})
        OR (
          occurred_at >= $lookback
          AND event_type IN (${NON_METADATA_TYPES_SQL})
          AND ${RELEVANT_TURN_ITEM_SQL}
        )
      )${upperClause}
    ORDER BY sequence ASC
    LIMIT $limit
  `;
};

type EventQueryParams = {
  $after: number;
  $limit: number;
  $lookback?: string;
  $until?: string;
};

/**
 * Lazily streams rollup-relevant committed `EventEnvelope`s from a read-only `state.sqlite`.
 * Safe beside a running WAL-mode Daemon: short keyset batches never hold a long read snapshot
 * and never write to the database.
 */
export function* iterateStateSqliteEvents(
  stateDbPath: string,
  options?: StateSqliteReadOptions
): Generator<EventEnvelope, void, undefined> {
  const batchSize = Math.max(1, Math.trunc(options?.batchSize ?? DEFAULT_BATCH_SIZE));
  const sinceHour = options?.sinceHour;
  const untilHour = options?.untilHour;

  const lookbackIso =
    sinceHour === undefined
      ? undefined
      : new Date(Date.parse(sinceHour) - TURN_LOOKBACK_MS).toISOString();

  const db = openReadOnlyDb(stateDbPath);

  try {
    const query = db.query<RawEventRow, [EventQueryParams]>(
      buildEventsSql(lookbackIso !== undefined, untilHour !== undefined)
    );

    let after = 0;

    for (;;) {
      const params: EventQueryParams = { $after: after, $limit: batchSize };

      if (lookbackIso !== undefined) params.$lookback = lookbackIso;

      if (untilHour !== undefined) params.$until = untilHour;

      let count = 0;

      for (const row of query.iterate(params)) {
        count += 1;
        after = row.sequence;
        yield decodeRow(row);
      }

      if (count < batchSize) break;
    }
  } finally {
    db.close();
  }
}

type UsageQueryParams = {
  $from?: number;
  $to?: number;
};

/**
 * Lazily yields Agent Session `UsageBucket`s from a read-only `usage.sqlite`.
 * Uses an INNER JOIN on `session_map` so Harness work outside Polaris is never included.
 */
export function* iterateUsageSqliteBuckets(
  usageDbPath: string,
  options?: { readonly sinceHour?: UtcHour; readonly untilHour?: UtcHour }
): Generator<UsageBucket, void, undefined> {
  const db = openReadOnlyDb(usageDbPath);

  try {
    const where: Array<string> = [];
    const params: UsageQueryParams = {};

    if (options?.sinceHour !== undefined) {
      where.push("u.hour >= $from");
      params.$from = Date.parse(options.sinceHour);
    }

    if (options?.untilHour !== undefined) {
      where.push("u.hour < $to");
      params.$to = Date.parse(options.untilHour);
    }

    const whereSql = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;

    const query = db.query<RawUsageRow, [UsageQueryParams]>(
      `
        SELECT u.hour AS hour, u.harness AS harness, u.model AS model, m.session_id AS session_id,
          SUM(u.input) AS input,
          SUM(u.cache_read) AS cache_read,
          SUM(u.cache_write) AS cache_write,
          SUM(u.output) AS output,
          SUM(u.reasoning) AS reasoning,
          SUM(u.cache_write_1h) AS cache_write_1h
        FROM usage u
        INNER JOIN session_map m ON m.harness = u.harness AND m.native = u.native
        ${whereSql}
        GROUP BY u.hour, u.harness, u.model, m.session_id
        ORDER BY u.hour ASC, u.harness ASC, u.model ASC
        `
    );

    for (const row of query.iterate(params)) {
      yield new UsageBucket({
        hour: new Date(row.hour).toISOString(),
        harness: row.harness,
        model: row.model,
        sessionId: SessionId.make(row.session_id),
        tokens: new TokenCounts({
          input: row.input,
          cacheRead: row.cache_read,
          cacheWrite: row.cache_write,
          output: row.output,
          reasoning: row.reasoning,
          cacheWrite1h: row.cache_write_1h,
        }),
        reportedCost: null,
        longContext: [],
      });
    }
  } finally {
    db.close();
  }
}

interface MutableReadOptions {
  batchSize?: number;
  sinceHour?: UtcHour;
  untilHour?: UtcHour;
}

interface MutableUsageOptions {
  sinceHour?: UtcHour;
  untilHour?: UtcHour;
}

interface MutableFoldOptions {
  fromBeginning?: boolean;
  sinceHour?: UtcHour;
  untilHour?: UtcHour;
  usageBuckets?: Iterable<UsageBucket>;
}

/**
 * Folds a historic `state.sqlite` (and optional `usage.sqlite`) strictly read-only into
 * hourly `HourlyTelemetryReport` bodies using the same pure fold as live collection.
 */
export const foldStateSqlite = (
  stateDbPath: string,
  meta: ReportMetadata,
  options?: FoldStateSqliteOptions
): ReadonlyArray<HourlyTelemetryReport> => {
  const readOpts: MutableReadOptions = {};

  if (options?.batchSize !== undefined) readOpts.batchSize = options.batchSize;

  if (options?.sinceHour !== undefined) readOpts.sinceHour = options.sinceHour;

  if (options?.untilHour !== undefined) readOpts.untilHour = options.untilHour;

  const events = iterateStateSqliteEvents(stateDbPath, readOpts);

  const usageOpts: MutableUsageOptions = {};

  if (options?.sinceHour !== undefined) usageOpts.sinceHour = options.sinceHour;

  if (options?.untilHour !== undefined) usageOpts.untilHour = options.untilHour;

  const foldOpts: MutableFoldOptions = {};

  if (options?.fromBeginning !== undefined) foldOpts.fromBeginning = options.fromBeginning;

  if (options?.sinceHour !== undefined) foldOpts.sinceHour = options.sinceHour;

  if (options?.untilHour !== undefined) foldOpts.untilHour = options.untilHour;

  if (options?.usageDbPath !== undefined) {
    foldOpts.usageBuckets = iterateUsageSqliteBuckets(options.usageDbPath, usageOpts);
  }

  return foldEvents(events, meta, foldOpts);
};
