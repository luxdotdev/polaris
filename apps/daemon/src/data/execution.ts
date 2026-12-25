/** One prepared statement, a read-only transaction, a bounded read and an active-query deadline. */
import { type SQL, type ReservedSQL, type TransactionSQL } from "bun";
import { DataError, scrubCredentials, type DataSource, type DataValue } from "@polaris/protocol";
import { Effect, Match, Predicate, Redacted, Schema } from "effect";
import type { DataConnection } from "./connection.ts";
import { guardSql, type LexicalMode } from "./guard.ts";
import { budgetProjection, unpackBudget } from "./resultBudget.ts";
import { guardFunctions, type OutsideCalls } from "./functionGuard.ts";
import { catalogReadRefused, refuseCatalogColumn } from "./catalogRead.ts";
import { mysqlCatalogRead, mysqlCatalogStatement, mysqlVersion } from "./mysqlCatalogFacts.ts";
import {
  checkPostgresReadWithoutLocks,
  postgresCatalogRead,
  postgresLocksReadable,
} from "./postgresCatalogFacts.ts";
import { refuseMixedCall } from "./postgresMixedRead.ts";
import { inspected, watchPostgresRead } from "./postgresReadWatch.ts";
import { commitWindow } from "./writeCommit.ts";
import { DataPools } from "./pools.ts";
import { decodeResult, type RawResult, typeName } from "./values.ts";
import { serverEngine } from "./engine.ts";
import { serverFailure, type AgentStatement, type ServerFailure } from "./agentError.ts";
import { queryError } from "./queryError.ts";
import { sqliteRead } from "./sqlite/client.ts";
import { closedNote, uncheckedRefused } from "./closedViews.ts";
import { mysqlRelations, postgresTables } from "./readRelations.ts";
import {
  hiddenByClosedViews,
  resultVisibility,
  untracedNote,
  type ReadCatalog,
} from "./readVisibility.ts";

const invalid = (message: string, fix: string) =>
  new DataError({ code: "E-DATA-SQL", message, fix });

declare global {
  /** JSON.parse source text access and JSON.rawJSON: Bun implements both, TypeScript's lib lacks them. */
  interface JSON {
    rawJSON(text: string): { readonly rawJSON: string };
    parse<T>(
      text: string,
      reviver: (key: string, value: T, context: { readonly source?: string }) => T
    ): T;
  }
}

/** A parsed document whose numbers, booleans and nulls are JSON.rawJSON source text. */
type JsonDocument =
  | ReturnType<typeof JSON.rawJSON>
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<JsonDocument>
  | { readonly [key: string]: JsonDocument };

/**
 * Bun serialises a Postgres json/jsonb parameter with JSON.stringify, so a string becomes a JSON
 * string. An object whose toJSON is the parsed document, numbers kept as their source, binds whole.
 */
function postgresJson(text: string) {
  let parsed: JsonDocument;

  try {
    parsed = JSON.parse<JsonDocument>(text, (_key, value, context) =>
      value === null || Predicate.isNumber(value) || Predicate.isBoolean(value)
        ? JSON.rawJSON(context.source ?? JSON.stringify(value))
        : value
    );
  } catch {
    throw invalid("This JSON parameter is not valid JSON.", "Supply complete JSON text.");
  }

  return { toJSON: () => parsed };
}

export function bindValues(params: ReadonlyArray<DataValue>, engine: DataSource["engine"]) {
  return params.map((value) => {
    if (value === null || !Predicate.isObject(value)) return value;

    return Match.value(value).pipe(
      Match.tag("BigInt", "Numeric", (v) => v.value),
      Match.tag("Json", (v) => (engine === "postgres" ? postgresJson(v.text) : v.text)),
      Match.tag("Timestamp", (v) => v.iso),
      Match.tag("Bytes", (v) => {
        if (v.base64 === undefined)
          throw invalid(
            "This binary parameter has no bindable bytes.",
            "Reload the original value before editing it."
          );
        const bytes = Buffer.from(v.base64, "base64");

        if (bytes.length !== v.length || bytes.toString("base64") !== v.base64)
          throw invalid(
            "This binary parameter is incomplete.",
            "Reload the original value before editing it."
          );

        return bytes;
      }),
      Match.orElse(() => {
        throw invalid(
          "This parameter is a display-only value.",
          "Supply the original value instead of a bytes preview or truncated value."
        );
      })
    );
  });
}

export interface ReadInput {
  source: DataSource;
  connection: DataConnection;
  sql: string;
  params?: ReadonlyArray<DataValue>;
  limit: number;
  timeoutMs?: number;
  /** Only Daemon-authored catalog SQL can interpret binary-collated metadata as text. */
  catalogText?: boolean;
  /**
   * An agent's call: say which columns may show a credential, and keep row values out of errors.
   * The user's own reads don't ask.
   */
  redact?: boolean;
}

export const knownCredentials = (connection: DataConnection) => [
  connection.password,
  Redacted.make(encodeURIComponent(Redacted.value(connection.password))),
];

export interface Active {
  query?: SQL.Query<unknown>;
  stopped: boolean;
  kill: Promise<unknown>;
  /** Set on an agent's call, whose errors must not quote a row. */
  readonly agent?: AgentStatement | undefined;
}

type TransactionInput = Pick<ReadInput, "source" | "connection" | "timeoutMs" | "redact"> & {
  readonly sql?: string;
};

/** The agent's statement, when an agent will see this call's errors. */
export const agentStatement = (input: TransactionInput): AgentStatement | undefined =>
  input.redact === true
    ? {
        engine: serverEngine(input.source.engine),
        sql: input.sql ?? "",
        database: input.source.database,
      }
    : undefined;

/** How `queryError` treats this call's failures. */
const errorsOf = (input: TransactionInput) =>
  [knownCredentials(input.connection), { agent: agentStatement(input) }] as const;

function cancellation(
  active: Active,
  connection: ReservedSQL,
  control: SQL,
  engine: "postgres" | "mysql",
  id: number
) {
  if (active.stopped) return;
  active.stopped = true;

  if (engine === "postgres") {
    void active.query?.cancel();

    return;
  }

  // The target reservation is held until this KILL and the transaction rollback both settle.
  active.kill = control.unsafe(`KILL QUERY ${id}`).catch(async () => {
    await connection.close({ timeout: 0 });
  });
}

export async function configure(tx: TransactionSQL, engine: "postgres" | "mysql", timeout: number) {
  if (engine === "postgres") {
    await tx`SELECT set_config('statement_timeout', ${String(timeout)}, true)`;
    await tx`SET LOCAL standard_conforming_strings = on`;
    await tx`SET LOCAL TIME ZONE 'UTC'`;

    return { engine, standardConformingStrings: true } as const;
  }

  await tx`SET SESSION max_execution_time = ${timeout}`;
  await tx`SET SESSION time_zone = '+00:00'`;
  let sqlMode: string | null = null;
  let foldTableNames = false;
  let version: number | undefined;

  try {
    const [settings] = await tx<
      Array<{ mode: string; casing: string; version: string }>
    >`SELECT @@session.sql_mode AS mode, CAST(VERSION() AS CHAR) AS version,
      IF(@@global.lower_case_table_names = 0, 'exact', 'folded') AS casing`;

    sqlMode = Schema.decodeUnknownSync(Schema.String)(settings?.mode);
    foldTableNames = settings?.casing === "folded";
    version = mysqlVersion(settings?.version ?? "");
  } catch {
    /* Unknown mode is deliberately handled by the conservative lexer. */
  }

  return { engine, sqlMode, foldTableNames, version } as const;
}

async function boundedRead(tx: TransactionSQL, input: ReadInput, active: Active) {
  const mode = await configure(tx, serverEngine(input.source.engine), input.timeoutMs ?? 30000);
  const checked = guardSql(input.sql, mode);

  if (mode.engine === "postgres")
    return input.redact === true
      ? agentPostgresRead(tx, input, active, checked.sql, mode)
      : userPostgresRead(tx, input, active, checked.sql, mode);

  await guardFunctions(tx, checked.sql, mode, false, input.redact === true);
  const params = readParams(input, active);
  const statement = mysqlStatement(input, mode, checked);

  const sql =
    input.redact === true
      ? await mysqlCatalogRead(tx, statement, mode, input.source.database)
      : statement;

  // Before the statement runs, so nothing it answers can tell what a catalog holds (V-560).
  const listed = input.redact === true ? await listedMysql(tx, input, sql, mode) : undefined;

  const raw = await mysqlRead(tx, active, sql, params, input.limit + 1, {
    catalog: sql === statement ? undefined : mode,
  });

  return { raw, hidden: credentialColumns(active, sql, mode, raw, listed) };
}

function readParams(input: ReadInput, active: Active) {
  if (active.stopped) throw invalid("The query was cancelled.", "Run it again when needed.");

  return bindValues(input.params ?? [], input.source.engine);
}

async function userPostgresRead(
  tx: TransactionSQL,
  input: ReadInput,
  active: Active,
  sql: string,
  mode: LexicalMode
) {
  await guardFunctions(tx, sql, mode);
  const raw = await cursorRead(tx, active, sql, readParams(input, active), input.limit + 1);

  return { raw, hidden: undefined };
}

async function agentPostgresRead(
  tx: TransactionSQL,
  input: ReadInput,
  active: Active,
  sql: string,
  mode: LexicalMode
) {
  const { calls, plan } = await prepareAgentRead(tx, sql, mode);
  const params = readParams(input, active);
  const projects = plan.sql !== sql;
  refuseMixedCall(plan.ids, calls?.written === true);
  const options = { catalog: projects ? mode : undefined };

  const run = (watch?: ReadOptions["watch"]) =>
    cursorRead(tx, active, plan.sql, params, input.limit + 1, { ...options, watch });

  if (!(await postgresLocksReadable(tx))) {
    await checkPostgresReadWithoutLocks(tx, sql, mode, calls?.any === true || projects);
    const raw = await run();

    return { raw, hidden: credentialColumns(active, plan.sql, mode, raw, await unlisted(tx, raw)) };
  }

  const watch = watchPostgresRead(tx, { sql, mode, plan, called: calls?.ids ?? [] });

  await watch.starting();

  // PostgreSQL aborts the transaction on an error; the savepoint lets the watch still ask why.
  // The driver copies a returned array without its columns, so the result goes in an object.
  const { raw } = await tx
    .savepoint(async () => ({ raw: await run(watch) }))
    .catch(function explain(error: Error) {
      return active.stopped ? Promise.reject(error) : watch.failed(error);
    });

  if (active.stopped) return { raw, hidden: undefined };
  const listed = (await watch.settled()) ?? (await unlisted(tx, raw));

  return { raw, hidden: credentialColumns(active, plan.sql, mode, raw, listed) };
}

interface AgentReadPlan {
  readonly calls: OutsideCalls | undefined;
  readonly plan: Awaited<ReturnType<typeof postgresCatalogRead>>;
}

/** Polaris's own catalog reads before the statement, whose locks can't pass for its own (V-567). */
const prepareAgentRead = (tx: TransactionSQL, sql: string, mode: LexicalMode) =>
  inspected(tx, async (inner): Promise<AgentReadPlan> => {
    const calls = await guardFunctions(inner, sql, mode, false, true);

    return { calls, plan: await postgresCatalogRead(inner, sql, mode) };
  });

function mysqlStatement(input: ReadInput, mode: LexicalMode, checked: ReturnType<typeof guardSql>) {
  if (!["SHOW", "DESCRIBE", "DESC", "EXPLAIN"].includes(checked.keyword)) return checked.sql;

  const catalog =
    input.redact === true
      ? mysqlCatalogStatement(checked.sql, mode, input.source.database)
      : undefined;

  if (catalog !== undefined) return catalog;

  throw invalid(
    "Polaris can't bound this statement's output on MySQL yet.",
    "Use describe, or SELECT from information_schema."
  );
}

/** What a MySQL read reaches, or a refusal when that is a catalog. */
async function listedMysql(tx: TransactionSQL, input: ReadInput, sql: string, mode: LexicalMode) {
  const listed = await mysqlRelations(tx, sql, mode, input.source.database).catch(
    function unlistedMysql() {
      throw catalogReadRefused(
        "Polaris couldn't list the views and functions this statement uses, so it can't check whether it reads a database catalog.",
        "Try again, or read fewer tables, views and functions in one statement."
      );
    }
  );

  if (listed.unchecked !== undefined && listed.unchecked.length > 0)
    throw uncheckedRefused(listed.unchecked);

  if (listed.catalogView === true) throw catalogReadRefused();

  return listed;
}

/** A catalog that can't be read leaves every table suspect. */
const unlisted = async (tx: TransactionSQL, raw: RawResult): Promise<ReadCatalog> => ({
  relations: [],
  unlisted: true,
  tables: await originTables(tx, raw),
});

/** Columns to hide from an agent. */
function credentialColumns(
  active: Active,
  sql: string,
  mode: LexicalMode,
  raw: RawResult,
  catalog: ReadCatalog | undefined
) {
  if (catalog === undefined || active.stopped) return undefined;
  const { columns, untraced } = resultVisibility(sql, raw.columns, mode, catalog, raw.width);

  if (hiddenByClosedViews(sql, raw.columns, mode, catalog))
    return { columns, note: closedNote(catalog.closed ?? []) };

  return untraced ? { columns, note: untracedNote } : { columns };
}

/** The result columns' origins that are tables; none when that can't be read either. */
async function originTables(tx: TransactionSQL, raw: RawResult) {
  const ids = raw.columns.flatMap(({ table }) => (Predicate.isNumber(table) ? [table] : []));

  return tx
    .savepoint(function listTables(inner) {
      return postgresTables(inner, ids);
    })
    .catch(function unlisted() {
      return [];
    });
}

interface ReadOptions {
  /** A bound on the rows' total size, when not a read's own. */
  readonly bytes?: number;
  /** Set when the SQL was rewritten for a catalog read, whose errors name what an agent may not see. */
  readonly catalog?: LexicalMode | undefined;
  /** Told when the statement is planned but none of it has run, and when its text is refused. */
  readonly watch?:
    | { readonly planned: () => Promise<void>; readonly refused: (failure: ServerFailure) => void }
    | undefined;
}

export async function mysqlRead(
  tx: TransactionSQL,
  active: Active,
  sql: string,
  params: Array<ReturnType<typeof bindValues>[number] | Uint8Array>,
  limit: number,
  { bytes, catalog }: ReadOptions = {}
) {
  const metadata =
    tx<RawResult>`${tx.unsafe(`SELECT * FROM (\n${sql}\n) AS polaris_capped LIMIT 0`, params)}`.raw();

  active.query = metadata;

  const described = await metadata.catch((error) => {
    if (catalog !== undefined)
      refuseCatalogColumn(serverFailure(error), active.agent?.sql ?? "", catalog);

    throw queryError(error, [], {
      location: { sql, prefix: "SELECT * FROM (\n" },
      agent: active.agent,
    });
  });

  if (active.stopped) throw invalid("The query was cancelled.", "Run it again when needed.");
  const projection = budgetProjection(sql, described.columns, "mysql", limit, bytes);
  const query = tx<RawResult>`${tx.unsafe(projection.sql, params)}`.raw();
  active.query = query;

  return Object.assign(unpackBudget(await query, projection.columns, projection.tooWide, bytes), {
    width: described.columns.length,
  });
}

export async function cursorRead(
  tx: TransactionSQL,
  active: Active,
  sql: string,
  params: Array<ReturnType<typeof bindValues>[number] | Uint8Array>,
  limit: number,
  { bytes, catalog, watch }: ReadOptions = {}
) {
  const declare = tx`${tx.unsafe(`DECLARE polaris_data NO SCROLL CURSOR FOR\n${sql}`, params)}`;
  active.query = declare;
  await declare.catch((error) => {
    watch?.refused(serverFailure(error));

    if (catalog !== undefined)
      refuseCatalogColumn(serverFailure(error), active.agent?.sql ?? "", catalog);

    throw queryError(error, [], {
      location: { sql, prefix: "DECLARE polaris_data NO SCROLL CURSOR FOR\n" },
      agent: active.agent,
    });
  });

  await watch?.planned();
  const describe = tx.unsafe<RawResult>("FETCH FORWARD 0 FROM polaris_data").simple().raw();
  active.query = describe;
  const metadata = await describe;
  await tx`CLOSE polaris_data`;
  const projection = budgetProjection(sql, metadata.columns, "postgres", limit, bytes);
  active.query = tx`${tx.unsafe(`DECLARE polaris_data NO SCROLL CURSOR FOR\n${projection.sql}`, params)}`;
  await active.query;
  const result: RawResult = Object.assign([], { columns: metadata.columns });

  while (result.length < limit) {
    const query = tx
      .unsafe<RawResult>(`FETCH FORWARD ${Math.min(16, limit - result.length)} FROM polaris_data`)
      .simple()
      .raw();

    active.query = query;
    const batch = await query;
    result.push(...batch);

    if (batch.length < 16 || active.stopped) break;
  }

  await tx`CLOSE polaris_data`;

  return unpackBudget(result, projection.columns, projection.tooWide, bytes);
}

export async function executeTransaction<A>(
  pools: DataPools,
  input: TransactionInput,
  signal: AbortSignal,
  options: string,
  work: (tx: TransactionSQL, active: Active) => Promise<A>
) {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), input.timeoutMs ?? 30000);
  const combined = AbortSignal.any([signal, deadline.signal]);

  const lease = await pools.acquire(input.source, input.connection).catch((error) => {
    clearTimeout(timer);
    throw queryError(error, ...errorsOf(input));
  });

  let reserved: ReservedSQL | undefined;

  const active: Active = {
    stopped: false,
    kill: Promise.resolve(),
    agent: agentStatement(input),
  };

  let abort = () => {};

  const commit = commitWindow(async () => {
    await reserved?.close({ timeout: 0 });
  });

  const expired = () => deadline.signal.aborted;

  try {
    reserved = await lease.sql.reserve({ signal: combined });
    const connection = reserved;

    const ids =
      input.source.engine === "mysql"
        ? await connection<Array<{ id: number }>>`SELECT CONNECTION_ID() AS id`
        : [{ id: 0 }];

    const id = Schema.decodeUnknownSync(Schema.Int)(ids[0]?.id);
    abort = () => {
      if (!commit.sent)
        cancellation(active, connection, lease.control, serverEngine(input.source.engine), id);
    };

    combined.addEventListener("abort", abort, { once: true });

    if (combined.aborted) abort();

    const transaction = connection.begin(options, async (tx) => {
      try {
        const result = await work(tx, active);

        if (active.stopped) throw invalid("The query was cancelled.", "Run it again when needed.");

        if (options === "") {
          // The callback returning sends COMMIT; cancellation must stop before returning to the driver.
          clearTimeout(timer);
          commit.start();
        }

        return { value: result };
      } finally {
        await active.kill;
      }
    });

    const result = await commit.wait(transaction);

    if (active.stopped)
      throw new DataError({
        code: expired() ? "E-DATA-TIMEOUT" : "E-DATA-CANCELLED",
        message: expired() ? "The query exceeded its time limit." : "The query was cancelled.",
        fix: "Narrow the query before trying again.",
      });

    return result.value;
  } catch (error) {
    if (commit.sent) throw queryError(error, ...errorsOf(input));

    if (signal.aborted)
      throw new DataError({
        code: "E-DATA-CANCELLED",
        message: "The query was cancelled.",
        fix: "Run it again when needed.",
      });

    if (expired())
      throw new DataError({
        code: "E-DATA-TIMEOUT",
        message: "The query exceeded its time limit.",
        fix: "Narrow the query and try again.",
      });
    throw queryError(error, ...errorsOf(input));
  } finally {
    clearTimeout(timer);
    combined.removeEventListener("abort", abort);
    await active.kill;

    await releaseConnection(reserved, serverEngine(input.source.engine));

    await lease.release();
  }
}

async function releaseConnection(reserved: ReservedSQL | undefined, engine: "postgres" | "mysql") {
  if (!reserved) return;

  try {
    if (engine === "mysql") await reserved.close({ timeout: 0 });
    else {
      await reserved`SELECT pg_advisory_unlock_all()`;
      await reserved`RESET ALL`;
      reserved.release();
    }
  } catch {
    await reserved.close({ timeout: 0 });
  }
}

export async function executeRead(pools: DataPools, input: ReadInput, signal: AbortSignal) {
  const { raw, hidden } = await executeTransaction(
    pools,
    input,
    signal,
    "read only",
    (tx, active) => boundedRead(tx, input, active)
  );

  const decoded = decodeResult(
    raw,
    serverEngine(input.source.engine),
    knownCredentials(input.connection),
    input.catalogText
  );

  const columns = decoded.columns.slice(0, 256).map((column) => ({
    name: scrubCredentials(column.name, knownCredentials(input.connection)).slice(0, 256),
    type: typeName(serverEngine(input.source.engine), column),
  }));

  return {
    columns,
    rows: decoded.rows.slice(0, input.limit).map((row) => row.slice(0, 256)),
    truncated:
      raw.truncated === true || decoded.rows.length > input.limit || decoded.columns.length > 256,
    ...(hidden === undefined ? undefined : { hidden: hidden.columns }),
    ...(hidden?.note === undefined ? undefined : { hiddenNote: hidden.note }),
  };
}

/** A bounded read of any engine. */
export interface ReadResult {
  readonly columns: ReadonlyArray<{ readonly name: string; readonly type: string }>;
  readonly rows: DataValue[][];
  readonly truncated: boolean;
  /** For each column, whether to hide its values; absent unless `redact` was asked for. */
  readonly hidden?: ReadonlyArray<boolean>;
  /** Why some are hidden that the database user could have shown to be safe. */
  readonly hiddenNote?: string;
}

export function readEffect(
  pools: DataPools,
  input: ReadInput
): Effect.Effect<ReadResult, DataError> {
  if (input.source.engine === "sqlite") {
    const file = input.connection.file;

    return file === undefined
      ? Effect.fail(
          new DataError({
            code: "E-DATA-SQL",
            message: "This SQLite source has no file.",
            fix: "The user can check this data source in Data (⌘4).",
          })
        )
      : sqliteRead(file, input);
  }

  let running: ReturnType<typeof executeRead> | undefined;

  return Effect.tryPromise({
    try: (signal) => {
      running = executeRead(pools, input, signal);

      return running;
    },
    catch: (error) => queryError(error, ...errorsOf(input)),
  }).pipe(
    Effect.onInterrupt(() =>
      Effect.promise(async () => {
        await running?.catch(() => {});
      })
    )
  );
}
