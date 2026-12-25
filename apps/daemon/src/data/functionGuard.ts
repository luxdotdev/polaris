/** Catalog checks run on the same read-only reservation as the user's statement. */
import type { SQL } from "bun";
import { DataError } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { catalogReadRefused } from "./catalogRead.ts";
import { PURE_EXTENSIONS } from "./postgresMixedRead.ts";
import {
  allowedPostgresCatalogFunction,
  reviewedPostgresFunctions,
} from "./postgresCatalogFacts.ts";
import {
  attributeNames,
  deniedFunction,
  functionCalls,
  guardFunctionCalls,
  type LexicalMode,
} from "./guard.ts";

/** Volatile built-ins that only read: the read path refuses every other volatile system function. */
export const READ_VOLATILE = [
  "random",
  "random_normal",
  "array_sample",
  "array_shuffle",
  "clock_timestamp",
  "timeofday",
  "timezone",
  "gen_random_uuid",
  "uuidv4",
  "uuidv7",
  "uuid_generate_v1",
  "uuid_generate_v1mc",
  "uuid_generate_v4",
  "gen_random_bytes",
  "currval",
  "lastval",
  "current_query",
  "pg_current_wal_lsn",
  "pg_current_wal_insert_lsn",
  "pg_current_wal_flush_lsn",
  "pg_is_in_recovery",
  "pg_is_wal_replay_paused",
  "pg_get_wal_replay_pause_state",
  "pg_last_wal_receive_lsn",
  "pg_last_wal_replay_lsn",
  "pg_last_xact_replay_timestamp",
  "pg_database_size",
  "pg_relation_size",
  "pg_table_size",
  "pg_indexes_size",
  "pg_total_relation_size",
  "pg_tablespace_size",
  "pg_blocking_pids",
  "pg_safe_snapshot_blocking_pids",
  "pg_lock_status",
  "pg_partition_tree",
  "pg_partition_ancestors",
  "pg_sequence_last_value",
  "pg_xact_commit_timestamp",
  "pg_last_committed_xact",
  "pg_xact_status",
  "txid_status",
  "pg_jit_available",
  "pg_notification_queue_usage",
];

const refuse = () => {
  throw new DataError({
    code: "E-DATA-READ-ONLY",
    message: "This statement calls a function that can act outside its transaction.",
    fix: "Remove the privileged function and connect with a SELECT-only database user.",
  });
};

/** MySQL's "command denied" for a table. */
const deniedTable = Schema.decodeUnknownOption(Schema.Struct({ errno: Schema.Literal(1142) }));

export const unreadableCatalog = (error: Error): never => {
  if (Option.isNone(deniedTable(error))) throw error;

  throw new DataError({
    code: "E-DATA-READ-ONLY",
    message:
      "Polaris can't check the functions in this statement: this database user can't read MySQL's lists of loadable functions.",
    fix: "Ask a database admin to grant this user SELECT on mysql.func and on performance_schema.user_defined_functions, or remove function calls from this statement.",
  });
};

interface Proc {
  id: string;
  name: string;
  schema: string;
  unsafe: boolean;
  attribute: boolean;
  catalog: boolean;
  /** It is SQL or procedural code that could read a catalog, or an aggregate that runs such code. */
  written: boolean;
}

/** What a checked PostgreSQL statement calls outside `pg_catalog`. */
export interface OutsideCalls {
  readonly any: boolean;
  readonly written: boolean;
  readonly ids: ReadonlyArray<string>;
}

/** Volatile built-ins a write may also call; setval is refused since a dry run can't undo it. */
export const WRITE_VOLATILE = [...READ_VOLATILE, "nextval"];

/** unsafe: flagged for a direct call; attribute: callable as `(arg).name` with one argument. */
const postgresProcs = (tx: SQL, names: string[], builtinsOnly: boolean) =>
  tx<Proc[]>`
    SELECT p.oid::pg_catalog.text AS id, p.proname AS name, n.nspname AS schema,
      p.pronargs >= 1 AND p.pronargs - p.pronargdefaults <= 1
        AND p.proargtypes[0] <> 'pg_catalog.internal'::pg_catalog.regtype AS attribute,
      (n.nspname = 'information_schema' OR (n.nspname = 'pg_catalog'
        AND (p.provolatile <> 'i' OR p.proretset))) AS catalog,
      (l.lanname NOT IN ('internal', 'c') OR EXISTS (SELECT 1 FROM pg_catalog.pg_aggregate a
        JOIN pg_catalog.pg_proc s ON s.oid IN (a.aggtransfn, a.aggfinalfn, a.aggcombinefn,
          a.aggserialfn, a.aggdeserialfn, a.aggmtransfn, a.aggminvtransfn, a.aggmfinalfn)
        JOIN pg_catalog.pg_language sl ON sl.oid = s.prolang
        WHERE a.aggfnoid = p.oid AND (sl.lanname NOT IN ('internal', 'c') OR (n.nspname <> 'pg_catalog'
          AND s.pronamespace = 'pg_catalog'::pg_catalog.regnamespace
          AND (s.provolatile <> 'i' OR s.proretset) AND s.proname <> ALL(${reviewedPostgresFunctions()}::text[]))))) AS written,
      (${builtinsOnly} AND n.nspname <> 'pg_catalog')
        OR (p.prosecdef AND (r.rolsuper OR NOT pg_catalog.pg_has_role(p.proowner, 'USAGE')
          OR (r.rolbypassrls AND NOT me.rolbypassrls) OR (r.rolreplication AND NOT me.rolreplication)
          OR (r.rolcreaterole AND NOT me.rolcreaterole) OR (r.rolcreatedb AND NOT me.rolcreatedb)))
        OR NOT coalesce(ext.name = ANY(${PURE_EXTENSIONS}::text[]), true)
        OR (p.provolatile = 'v' AND (n.nspname = 'pg_catalog' OR ext.name IS NOT NULL)
        AND NOT p.proname = ANY(${builtinsOnly ? WRITE_VOLATILE : READ_VOLATILE}::text[])
        AND left(p.proname, 12) <> 'pg_stat_get_') AS unsafe
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_catalog.pg_language l ON l.oid=p.prolang
    JOIN pg_catalog.pg_roles r ON r.oid=p.proowner
    JOIN pg_catalog.pg_roles me ON me.rolname=current_user
    LEFT JOIN LATERAL (SELECT e.extname AS name FROM pg_catalog.pg_depend d
      JOIN pg_catalog.pg_extension e ON e.oid=d.refobjid
      WHERE d.classid='pg_catalog.pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e' LIMIT 1) ext ON true
    WHERE p.proname = ANY(${names}::text[])`;

/**
 * Called names matching a loadable function, or a stored function the read path refuses, under the
 * server's own identifier collation (utf8mb3_general_ci folds accents and trailing spaces).
 */
const mysqlUnsafe = async (tx: SQL, names: string[], builtinsOnly: boolean) => {
  const [ps] = await tx<
    Array<{ enabled: number | bigint | string }>
  >`SELECT @@performance_schema AS enabled`;

  if (Number(ps?.enabled) !== 1)
    throw new DataError({
      code: "E-DATA-READ-ONLY",
      message:
        "Polaris can't list this server's loadable functions while performance_schema is off.",
      fix: "Turn performance_schema on, or remove function calls from this statement.",
    });

  return await tx<Array<{ name: string }>>`SELECT f.name FROM (
      SELECT name FROM mysql.func
      UNION ALL SELECT udf_name FROM performance_schema.user_defined_functions
      UNION ALL SELECT ROUTINE_NAME FROM information_schema.ROUTINES
        WHERE ${builtinsOnly} OR (ROUTINE_TYPE = 'FUNCTION' AND (SECURITY_TYPE = 'DEFINER'
          OR SQL_DATA_ACCESS NOT IN ('READS SQL DATA', 'NO SQL')))) f
    JOIN JSON_TABLE(${JSON.stringify(names)}, '$[*]' COLUMNS (called VARCHAR(255) PATH '$')) c
      ON CONVERT(f.name USING utf8mb3) COLLATE utf8mb3_general_ci
        = CONVERT(c.called USING utf8mb3) COLLATE utf8mb3_general_ci
    LIMIT 1`.catch(unreadableCatalog);
};

/** `pg_temp` is an alias: the catalog lists each session's own schema as `pg_temp_<n>`. */
const inSchema = (called: string, schema: string) =>
  called === schema || (called === "pg_temp" && schema.startsWith("pg_temp_"));

export async function guardFunctions(
  tx: SQL,
  sql: string,
  mode: LexicalMode,
  builtinsOnly = false,
  agentCatalog = false
): Promise<OutsideCalls | undefined> {
  guardFunctionCalls(sql, mode);
  const calls = functionCalls(sql, mode);
  const attributes = attributeNames(sql, mode);

  if (calls.length === 0 && attributes.length === 0) return;

  if (mode.engine === "mysql") {
    const names = calls.map((call) => call.name);

    if ((await mysqlUnsafe(tx, names, builtinsOnly)).length) refuse();

    return;
  }

  const names = [...new Set([...calls.map((call) => call.name), ...attributes])];
  const procs = await postgresProcs(tx, names, builtinsOnly);

  const called = (fn: Proc) =>
    calls.some(
      (call) =>
        call.name === fn.name && (call.schema === undefined || inSchema(call.schema, fn.schema))
    );

  const attribute = (fn: Proc) => fn.attribute && attributes.includes(fn.name);

  if (
    agentCatalog &&
    procs.some(
      (fn) =>
        fn.catalog &&
        (fn.schema !== "pg_catalog" || !allowedPostgresCatalogFunction(fn.name)) &&
        (called(fn) || attribute(fn))
    )
  )
    throw catalogReadRefused();
  const callsUnsafe = procs.some((fn) => fn.unsafe && called(fn));

  const viaAttribute = procs.some(
    (fn) => attribute(fn) && (fn.unsafe || deniedFunction(fn.name, mode))
  );

  if (callsUnsafe || viaAttribute) refuse();

  const outside = procs.filter((fn) => fn.schema !== "pg_catalog" && (called(fn) || attribute(fn)));

  return {
    any: outside.length > 0,
    written: outside.some((fn) => fn.written),
    ids: outside.map((fn) => fn.id),
  };
}
