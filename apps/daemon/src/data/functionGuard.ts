/** Catalog checks run on the same read-only reservation as the user's statement. */
import type { TransactionSQL } from "bun";
import { DataError } from "@polaris/protocol";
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

interface Proc {
  name: string;
  schema: string;
  unsafe: boolean;
  attribute: boolean;
}

/** Extensions whose functions only compute; any other extension's functions are refused. */
export const PURE_EXTENSIONS = [
  "pgcrypto",
  "uuid-ossp",
  "citext",
  "hstore",
  "ltree",
  "pg_trgm",
  "unaccent",
  "fuzzystrmatch",
  "intarray",
  "cube",
  "earthdistance",
  "isn",
  "seg",
  "btree_gin",
  "btree_gist",
  "postgis",
  "vector",
];

/** unsafe: flagged for a direct call; attribute: callable as `(arg).name` with one argument. */
const postgresProcs = (tx: TransactionSQL, names: string[], builtinsOnly: boolean) =>
  tx<Proc[]>`
    SELECT p.proname AS name, n.nspname AS schema,
      p.pronargs >= 1 AND p.pronargs - p.pronargdefaults <= 1
        AND p.proargtypes[0] <> 'pg_catalog.internal'::pg_catalog.regtype AS attribute,
      (${builtinsOnly} AND n.nspname <> 'pg_catalog')
        OR (p.prosecdef AND (r.rolsuper OR NOT pg_catalog.pg_has_role(p.proowner, 'USAGE')))
        OR NOT coalesce(ext.name = ANY(${PURE_EXTENSIONS}::text[]), true) OR (NOT ${builtinsOnly}
        AND p.provolatile = 'v' AND (n.nspname = 'pg_catalog' OR ext.name IS NOT NULL)
        AND NOT p.proname = ANY(${READ_VOLATILE}::text[]) AND left(p.proname, 12) <> 'pg_stat_get_') AS unsafe
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_catalog.pg_roles r ON r.oid=p.proowner
    LEFT JOIN LATERAL (SELECT e.extname AS name FROM pg_catalog.pg_depend d
      JOIN pg_catalog.pg_extension e ON e.oid=d.refobjid
      WHERE d.classid='pg_catalog.pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e' LIMIT 1) ext ON true
    WHERE p.proname = ANY(${names}::text[])`;

/** Loadable functions from mysql.func and the UDF registration service (components). */
const mysqlProcs = async (tx: TransactionSQL, builtinsOnly: boolean) => {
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

  return tx<Array<{ name: string }>>`SELECT name FROM mysql.func
    UNION ALL SELECT udf_name AS name FROM performance_schema.user_defined_functions
    UNION ALL SELECT ROUTINE_NAME AS name FROM information_schema.ROUTINES WHERE ${builtinsOnly}`;
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function guardFunctions(
  tx: TransactionSQL,
  sql: string,
  mode: LexicalMode,
  builtinsOnly = false
) {
  guardFunctionCalls(sql, mode);
  const calls = functionCalls(sql, mode);
  const attributes = attributeNames(sql, mode);

  if (calls.length === 0 && attributes.length === 0) return;

  if (mode.engine === "mysql") {
    const loadable = await mysqlProcs(tx, builtinsOnly);

    if (loadable.some((fn) => calls.some((call) => same(call.name, fn.name)))) refuse();

    return;
  }

  const names = [...new Set([...calls.map((call) => call.name), ...attributes])];
  const procs = await postgresProcs(tx, names, builtinsOnly);

  const called = procs.some(
    (fn) =>
      fn.unsafe &&
      calls.some(
        (call) => call.name === fn.name && (call.schema === undefined || call.schema === fn.schema)
      )
  );

  const viaAttribute = procs.some(
    (fn) =>
      fn.attribute && attributes.includes(fn.name) && (fn.unsafe || deniedFunction(fn.name, mode))
  );

  if (called || viaAttribute) refuse();
}
