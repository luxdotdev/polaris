import { catalogDefault } from "./catalogDefaults.ts";
import type { SQL, TransactionSQL } from "bun";
import { catalogReadRefused, postgresQuote, projectCatalog } from "./catalogRead.ts";
import { isIdentifier } from "./readShape.ts";
import { readTokens, type ReadMode } from "./readTokens.ts";

const PG = new Map(
  Object.entries({
    pg_namespace: ["oid", "nspname"],
    pg_extension: ["extname", "extversion", "extnamespace"],
    pg_database: ["oid", "datname"],
    pg_enum: ["enumtypid", "enumsortorder", "enumlabel"],
    pg_class:
      "oid relname relnamespace reltype relam relpages reltuples relkind relnatts relchecks relhasindex relpersistence relispartition".split(
        " "
      ),
    pg_attribute:
      "attrelid attname atttypid attndims attnum atttypmod attnotnull atthasdef attidentity attgenerated attisdropped attcollation".split(
        " "
      ),
    pg_type:
      "oid typname typnamespace typlen typtype typcategory typrelid typelem typarray typbasetype typtypmod typnotnull".split(
        " "
      ),
    pg_index:
      "indexrelid indrelid indnatts indnkeyatts indisunique indisprimary indisexclusion indisvalid indkey indcollation indclass indoption".split(
        " "
      ),
    pg_constraint:
      "oid conname connamespace contype conrelid contypid conindid confrelid conkey confkey confupdtype confdeltype confmatchtype condeferrable condeferred convalidated".split(
        " "
      ),
    pg_indexes: ["schemaname", "tablename", "indexname", "tablespace"],
    pg_tables: ["schemaname", "tablename", "tablespace", "hasindexes"],
    pg_views: ["schemaname", "viewname"],
    pg_stat_user_tables:
      "relid schemaname relname seq_scan seq_tup_read idx_scan idx_tup_fetch n_tup_ins n_tup_upd n_tup_del n_tup_hot_upd n_live_tup n_dead_tup".split(
        " "
      ),
  })
);

const INFORMATION = new Map(
  Object.entries({
    schemata: ["catalog_name", "schema_name"],
    tables: ["table_catalog", "table_schema", "table_name", "table_type", "is_insertable_into"],
    columns:
      "table_catalog table_schema table_name column_name ordinal_position column_default is_nullable data_type character_maximum_length character_octet_length numeric_precision numeric_precision_radix numeric_scale datetime_precision udt_catalog udt_schema udt_name is_identity is_generated".split(
        " "
      ),
    views: ["table_catalog", "table_schema", "table_name", "is_updatable", "is_insertable_into"],
    table_constraints:
      "constraint_catalog constraint_schema constraint_name table_catalog table_schema table_name constraint_type is_deferrable initially_deferred".split(
        " "
      ),
    key_column_usage:
      "constraint_catalog constraint_schema constraint_name table_catalog table_schema table_name column_name ordinal_position position_in_unique_constraint".split(
        " "
      ),
    referential_constraints:
      "constraint_catalog constraint_schema constraint_name unique_constraint_catalog unique_constraint_schema unique_constraint_name match_option update_rule delete_rule".split(
        " "
      ),
    constraint_column_usage:
      "table_catalog table_schema table_name column_name constraint_catalog constraint_schema constraint_name".split(
        " "
      ),
  })
);

const PURE = new Set([
  "aclexplode",
  "aclitemin",
  "aclitemout",
  "age",
  "anyarray_out",
  "anyarray_recv",
  "anyarray_send",
  "anycompatiblearray_out",
  "anycompatiblearray_recv",
  "anycompatiblearray_send",
  "anycompatiblemultirange_in",
  "anycompatiblemultirange_out",
  "anycompatiblerange_in",
  "anycompatiblerange_out",
  "anyenum_out",
  "anymultirange_in",
  "anymultirange_out",
  "anyrange_in",
  "anyrange_out",
  "anytextcat",
  "array_in",
  "array_out",
  "array_recv",
  "array_sample",
  "array_send",
  "array_shuffle",
  "array_to_json",
  "array_to_string",
  "bpcharrecv",
  "bpcharsend",
  "cash_in",
  "cash_out",
  "clock_timestamp",
  "concat",
  "concat_ws",
  "convert",
  "convert_from",
  "convert_to",
  "cstring_recv",
  "cstring_send",
  "current_database",
  "current_date",
  "current_schema",
  "current_schemas",
  "current_user",
  "date",
  "date_add",
  "date_cmp_timestamptz",
  "date_eq_timestamptz",
  "date_ge_timestamptz",
  "date_gt_timestamptz",
  "date_in",
  "date_le_timestamptz",
  "date_lt_timestamptz",
  "date_ne_timestamptz",
  "date_out",
  "date_part",
  "date_subtract",
  "date_trunc",
  "enum_first",
  "enum_in",
  "enum_last",
  "enum_out",
  "enum_range",
  "enum_recv",
  "enum_send",
  "extract",
  "format",
  "format_type",
  "gen_random_uuid",
  "generate_series",
  "generate_subscripts",
  "get_current_ts_config",
  "getdatabaseencoding",
  "getpgusername",
  "has_any_column_privilege",
  "has_column_privilege",
  "has_database_privilege",
  "has_foreign_data_wrapper_privilege",
  "has_function_privilege",
  "has_language_privilege",
  "has_parameter_privilege",
  "has_schema_privilege",
  "has_sequence_privilege",
  "has_server_privilege",
  "has_table_privilege",
  "has_tablespace_privilege",
  "has_type_privilege",
  "inet_client_addr",
  "inet_client_port",
  "inet_server_addr",
  "inet_server_port",
  "interval_in",
  "interval_out",
  "interval_pl_timestamptz",
  "json_agg",
  "json_agg_strict",
  "json_array_elements",
  "json_array_elements_text",
  "json_build_array",
  "json_build_object",
  "json_each",
  "json_each_text",
  "json_object_agg",
  "json_object_agg_strict",
  "json_object_agg_unique",
  "json_object_agg_unique_strict",
  "json_object_keys",
  "json_populate_record",
  "json_populate_recordset",
  "json_to_record",
  "json_to_recordset",
  "json_to_tsvector",
  "jsonb_agg",
  "jsonb_agg_strict",
  "jsonb_array_elements",
  "jsonb_array_elements_text",
  "jsonb_build_array",
  "jsonb_build_object",
  "jsonb_each",
  "jsonb_each_text",
  "jsonb_object_agg",
  "jsonb_object_keys",
  "jsonb_path_exists_tz",
  "jsonb_path_match_tz",
  "jsonb_path_query",
  "jsonb_path_query_array_tz",
  "jsonb_path_query_first_tz",
  "jsonb_path_query_tz",
  "jsonb_populate_record",
  "jsonb_populate_record_valid",
  "jsonb_populate_recordset",
  "jsonb_to_record",
  "jsonb_to_recordset",
  "jsonb_to_tsvector",
  "length",
  "make_timestamptz",
  "money",
  "multirange_in",
  "multirange_out",
  "multirange_recv",
  "multirange_send",
  "mxid_age",
  "namerecv",
  "namesend",
  "now",
  "numeric",
  "oidvectortypes",
  "overlaps",
  "pg_available_extension_versions",
  "pg_available_extensions",
  "pg_backend_pid",
  "pg_basetype",
  "pg_char_to_encoding",
  "pg_client_encoding",
  "pg_collation_actual_version",
  "pg_collation_for",
  "pg_collation_is_visible",
  "pg_column_compression",
  "pg_column_is_updatable",
  "pg_column_size",
  "pg_conversion_is_visible",
  "pg_current_wal_lsn",
  "pg_database_collation_actual_version",
  "pg_database_size",
  "pg_describe_object",
  "pg_encoding_to_char",
  "pg_function_is_visible",
  "pg_get_function_identity_arguments",
  "pg_get_function_result",
  "pg_get_keywords",
  "pg_get_serial_sequence",
  "pg_get_userbyid",
  "pg_has_role",
  "pg_identify_object",
  "pg_identify_object_as_address",
  "pg_index_column_has_property",
  "pg_index_has_property",
  "pg_indexam_has_property",
  "pg_indexes_size",
  "pg_is_in_recovery",
  "pg_is_other_temp_schema",
  "pg_jit_available",
  "pg_my_temp_schema",
  "pg_opclass_is_visible",
  "pg_operator_is_visible",
  "pg_opfamily_is_visible",
  "pg_relation_is_publishable",
  "pg_relation_is_updatable",
  "pg_relation_size",
  "pg_sequence_parameters",
  "pg_size_pretty",
  "pg_sleep",
  "pg_snapshot_xip",
  "pg_stat_get_numscans",
  "pg_table_is_visible",
  "pg_table_size",
  "pg_tablespace_size",
  "pg_timezone_abbrevs",
  "pg_timezone_names",
  "pg_total_relation_size",
  "pg_trigger_depth",
  "pg_ts_config_is_visible",
  "pg_ts_dict_is_visible",
  "pg_ts_parser_is_visible",
  "pg_ts_template_is_visible",
  "pg_type_is_visible",
  "pg_typeof",
  "phraseto_tsquery",
  "plainto_tsquery",
  "quote_literal",
  "quote_nullable",
  "random",
  "random_normal",
  "range_in",
  "range_out",
  "range_recv",
  "range_send",
  "record_in",
  "record_out",
  "record_recv",
  "record_send",
  "regclass",
  "regclassin",
  "regclassout",
  "regcollationin",
  "regcollationout",
  "regconfigin",
  "regconfigout",
  "regdictionaryin",
  "regdictionaryout",
  "regexp_matches",
  "regexp_split_to_table",
  "regnamespacein",
  "regnamespaceout",
  "regoperatorin",
  "regoperatorout",
  "regprocedurein",
  "regprocedureout",
  "regprocin",
  "regprocout",
  "regrolein",
  "regroleout",
  "regtypein",
  "regtypeout",
  "row_security_active",
  "row_to_json",
  "session_user",
  "statement_timestamp",
  "string_to_table",
  "system_user",
  "textanycat",
  "textrecv",
  "textsend",
  "time",
  "time_in",
  "timeofday",
  "timestamp",
  "timestamp_cmp_timestamptz",
  "timestamp_eq_timestamptz",
  "timestamp_ge_timestamptz",
  "timestamp_gt_timestamptz",
  "timestamp_in",
  "timestamp_le_timestamptz",
  "timestamp_lt_timestamptz",
  "timestamp_ne_timestamptz",
  "timestamp_out",
  "timestamptz",
  "timestamptz_cmp_date",
  "timestamptz_cmp_timestamp",
  "timestamptz_eq_date",
  "timestamptz_eq_timestamp",
  "timestamptz_ge_date",
  "timestamptz_ge_timestamp",
  "timestamptz_gt_date",
  "timestamptz_gt_timestamp",
  "timestamptz_in",
  "timestamptz_le_date",
  "timestamptz_le_timestamp",
  "timestamptz_lt_date",
  "timestamptz_lt_timestamp",
  "timestamptz_mi_interval",
  "timestamptz_ne_date",
  "timestamptz_ne_timestamp",
  "timestamptz_out",
  "timestamptz_pl_interval",
  "timetz",
  "timetz_in",
  "timezone",
  "to_char",
  "to_date",
  "to_json",
  "to_jsonb",
  "to_number",
  "to_regclass",
  "to_regcollation",
  "to_regnamespace",
  "to_regoper",
  "to_regoperator",
  "to_regproc",
  "to_regprocedure",
  "to_regrole",
  "to_regtype",
  "to_regtypemod",
  "to_timestamp",
  "to_tsquery",
  "to_tsvector",
  "transaction_timestamp",
  "ts_debug",
  "ts_headline",
  "ts_match_tq",
  "ts_match_tt",
  "ts_parse",
  "ts_token_type",
  "txid_snapshot_xip",
  "unnest",
  "varcharrecv",
  "varcharsend",
  "version",
  "websearch_to_tsquery",
  "xml",
  "xml_in",
  "xml_is_well_formed",
  "xml_recv",
  "xml_send",
]);

export const allowedPostgresCatalogFunction = (name: string) => PURE.has(name);

export const postgresSystemSchema = (schema: string) =>
  schema === "pg_catalog" ||
  schema === "information_schema" ||
  /^pg_toast(?:_temp_\d+)?$/.test(schema);

export function postgresCatalogColumns(schema: string, table: string) {
  if (schema === "pg_catalog") return PG.get(table);

  return schema === "information_schema" ? INFORMATION.get(table) : undefined;
}

function postgresFacts(schema: string, name: string) {
  const columns = postgresCatalogColumns(schema, name);

  if (columns === undefined) throw catalogReadRefused();

  const select = columns.map((column) =>
    column === "column_default"
      ? `${catalogDefault(column, "postgres")} AS ${column}`
      : postgresQuote(column)
  );

  return `SELECT ${select.join(", ")} FROM ${postgresQuote(schema)}.${postgresQuote(name)}`;
}

export async function postgresCatalogRead(tx: SQL, sql: string, mode: ReadMode) {
  const tokens = readTokens(sql, mode);

  if (tokens === undefined) throw catalogReadRefused();
  const names = [...new Set(tokens.filter(isIdentifier).map((token) => token.lower))];

  const candidates = await tx<
    Array<{ id: string; schema: string; name: string; major: number; version: string }>
  >`
    SELECT c.oid::pg_catalog.text AS id, n.nspname AS schema, c.relname AS name,
      current_setting('server_version_num')::pg_catalog.int4 / 10000 AS major,
      current_setting('server_version') AS version
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE (n.nspname IN ('pg_catalog', 'information_schema', 'pg_toast') OR n.nspname LIKE 'pg_toast_temp_%'
      OR (c.relkind IN ('v', 'm') AND EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid AND d.deptype = 'e')))
      AND lower(c.relname) = ANY(${names}::pg_catalog.text[])`;

  const candidateNames = new Set(candidates.map((item) => item.name.toLowerCase()));

  const ids: string[] = [];

  const statement = projectCatalog(sql, mode, {
    quote: postgresQuote,
    nested: true,
    watches: (list, i) => isIdentifier(list[i]) && candidateNames.has(list[i]!.lower),
    project: (source) => {
      if (!("table" in source)) return undefined;

      const matching = candidates.filter(
        ({ schema, name }) =>
          name === source.table && (source.schema === undefined || schema === source.schema)
      );

      const [candidate] = matching;

      if (candidate === undefined) return undefined;

      if (matching.length !== 1) throw catalogReadRefused();
      const { schema, name, major, version } = candidate;

      if (major < 14 || major > 18)
        throw catalogReadRefused(`PostgreSQL ${version} is not supported for agent catalog reads.`);

      ids.push(candidate.id);

      return postgresFacts(schema, name);
    },
  });

  return { sql: statement, ids };
}

/** Whether this login can read `pg_locks`; the savepoint rolls back so the question leaves no lock. */
export async function postgresLocksReadable(tx: TransactionSQL) {
  const readable = new Error("pg_locks is readable");

  return tx
    .savepoint(async function readLocks(inner) {
      await inner`SELECT 1 FROM pg_catalog.pg_locks LIMIT 0`;
      throw readable;
    })
    .catch(function rolledBack(error) {
      return error === readable;
    });
}

/** The relations this transaction has locked. The function behind `pg_locks` doesn't lock the view. */
function heldLocks(tx: TransactionSQL) {
  return tx
    .savepoint(async function snapshotLocks(inner) {
      const rows = await inner<Array<{ id: string }>>`
      SELECT relation::pg_catalog.text AS id FROM pg_catalog.pg_lock_status()
      WHERE pid = pg_catalog.pg_backend_pid() AND locktype = 'relation' AND relation IS NOT NULL`;

      return rows.map(({ id }) => id);
    })
    .catch(function unreadableLocks() {
      return undefined;
    });
}

const locksUnreadable = () =>
  catalogReadRefused(
    "Polaris can't check which catalogs this statement reads: this database user can't read pg_locks.",
    "Ask a database admin to grant this user SELECT on pg_catalog.pg_locks, or read tables directly, without a catalog, a view, a table with row security, or a function outside pg_catalog."
  );

/** A name as written, and as PostgreSQL folds it: a word's ASCII letters only. */
const spellings = (sql: string, mode: ReadMode) => [
  ...new Set(
    (readTokens(sql, mode) ?? []).filter(isIdentifier).flatMap(({ text, lower }) => {
      const written = text ?? lower;

      return [written, lower, written.replace(/[A-Z]/g, (letter) => letter.toLowerCase())];
    })
  ),
];

/**
 * Without `pg_locks`, a read runs only when nothing in it could reach a catalog out of sight: no
 * catalog, routine, view or row policy, and no operator, cast or domain that runs a routine (ADR 0091).
 */
export async function checkPostgresReadWithoutLocks(
  tx: TransactionSQL,
  sql: string,
  mode: ReadMode,
  indirect: boolean
) {
  if (indirect) throw locksUnreadable();
  const names = spellings(sql, mode);

  // The cast to name[] cuts a long identifier where the server does.
  const [found] = await tx<Array<{ unseen: boolean }>>`
    SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_class c
      WHERE (c.relkind IN ('v', 'm') OR c.relrowsecurity)
        AND (c.relname = ANY(${names}::pg_catalog.text[]::pg_catalog.name[])
          OR lower(c.relname) = ANY(${names}::pg_catalog.text[])))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
      JOIN pg_catalog.pg_proc p ON p.oid = d.refobjid
      JOIN pg_catalog.pg_language l ON l.oid = p.prolang
      LEFT JOIN pg_catalog.pg_constraint k
        ON d.classid = 'pg_catalog.pg_constraint'::pg_catalog.regclass AND k.oid = d.objid
      WHERE d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass
        AND l.lanname NOT IN ('internal', 'c')
        AND (k.contypid <> 0 OR d.classid IN ('pg_catalog.pg_operator'::pg_catalog.regclass,
          'pg_catalog.pg_cast'::pg_catalog.regclass))) AS unseen`;

  if (found?.unseen !== false) throw locksUnreadable();
}

const mixedRead = () =>
  catalogReadRefused(
    "Polaris can't tell which catalog columns this statement's function, operator, cast, domain, view or row policy reads.",
    "Read the catalog in one statement, and the rest in another."
  );

/** Operators a statement can use without writing them: IN, USING, CASE, IS DISTINCT FROM, LIKE. */
const UNWRITTEN = ["=", "<>", "<", ">", "<=", ">=", "~~", "!~~", "~~*", "!~~*"];

/**
 * Nothing of Polaris's own is locked when the statement starts, so every catalog lock after it is
 * the statement's. Only a projected catalog, and what a projected view reads, may be there; and a
 * routine that could read the same catalog unprojected can't share its statement (ADR 0091).
 */
export async function checkPostgresCatalogLocks(
  tx: TransactionSQL,
  sql: string,
  mode: ReadMode,
  projected: ReadonlyArray<string>
) {
  const held = await heldLocks(tx);

  if (held === undefined) throw locksUnreadable();

  if (held.length === 0) return;
  const names = spellings(sql, mode);

  const [found] = await tx<Array<{ blocked: boolean; mixed: boolean }>>`
    WITH RECURSIVE approved(oid) AS (
      SELECT c.oid FROM pg_catalog.pg_class c WHERE c.oid::pg_catalog.text = ANY(${[...projected]}::pg_catalog.text[])
      UNION
      SELECT reference.parts[1]::pg_catalog.oid FROM approved a
      JOIN pg_catalog.pg_rewrite r ON r.ev_class = a.oid AND r.rulename = '_RETURN'
      CROSS JOIN LATERAL pg_catalog.regexp_matches(
        r.ev_action::pg_catalog.text, ':relid ([0-9]+)[[:space:]]', 'g') AS reference(parts))
    SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.oid::pg_catalog.text = ANY(${held}::pg_catalog.text[])
        AND c.relkind IN ('r', 'v', 'm', 'f', 'p')
        AND (n.nspname IN ('pg_catalog', 'information_schema', 'pg_toast')
          OR n.nspname LIKE 'pg_toast_temp_%'
          OR (c.relkind IN ('v', 'm') AND EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
            WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid AND d.deptype = 'e')))
        AND NOT EXISTS (SELECT 1 FROM approved a WHERE a.oid = c.oid)) AS blocked,
    ${projected.length > 0} AND (
      EXISTS (SELECT 1 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.oid::pg_catalog.text = ANY(${held}::pg_catalog.text[])
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND (c.relkind IN ('v', 'm') OR c.relrowsecurity))
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
        JOIN pg_catalog.pg_proc p ON p.oid = d.refobjid
        JOIN pg_catalog.pg_language l ON l.oid = p.prolang
        LEFT JOIN pg_catalog.pg_operator o
          ON d.classid = 'pg_catalog.pg_operator'::pg_catalog.regclass AND o.oid = d.objid
        LEFT JOIN pg_catalog.pg_constraint k
          ON d.classid = 'pg_catalog.pg_constraint'::pg_catalog.regclass AND k.oid = d.objid
        LEFT JOIN pg_catalog.pg_type t ON t.oid = k.contypid
        WHERE d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass
          AND l.lanname NOT IN ('internal', 'c')
          AND (d.classid = 'pg_catalog.pg_cast'::pg_catalog.regclass
            OR o.oprname = ANY(${UNWRITTEN}::pg_catalog.text[])
            OR pg_catalog.strpos(${sql}, o.oprname::pg_catalog.text) > 0
            OR t.typname = ANY(${names}::pg_catalog.text[]::pg_catalog.name[])))) AS mixed`;

  if (found?.blocked !== false) throw catalogReadRefused();

  if (found.mixed !== false) throw mixedRead();
}

/** Refused before the statement runs: its own call could read the catalog it also projects. */
export function refuseMixedCall(projected: ReadonlyArray<string>, written: boolean) {
  if (projected.length > 0 && written) throw mixedRead();
}
