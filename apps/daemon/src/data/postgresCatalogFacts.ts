import type { TransactionSQL } from "bun";
import { catalogReadRefused, postgresQuote, projectCatalog, schemaFacts } from "./catalogRead.ts";
import { isIdentifier } from "./readShape.ts";
import { readTokens, type ReadMode } from "./readTokens.ts";

const PG = new Map(
  Object.entries({
    pg_namespace: ["oid", "nspname"],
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
      "table_catalog table_schema table_name column_name ordinal_position is_nullable data_type character_maximum_length character_octet_length numeric_precision numeric_precision_radix numeric_scale datetime_precision udt_catalog udt_schema udt_name is_identity is_generated".split(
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
  "age",
  "now",
  "transaction_timestamp",
  "statement_timestamp",
  "clock_timestamp",
  "current_date",
  "timeofday",
  "date_trunc",
  "date_part",
  "to_char",
  "to_date",
  "to_timestamp",
  "random",
  "random_normal",
  "gen_random_uuid",
  "format_type",
  "pg_encoding_to_char",
  "pg_table_is_visible",
  "pg_type_is_visible",
  "pg_relation_size",
  "pg_table_size",
  "pg_indexes_size",
  "pg_total_relation_size",
  "pg_database_size",
  "pg_size_pretty",
  "pg_backend_pid",
  "pg_sleep",
  "pg_stat_get_numscans",
  "pg_is_in_recovery",
  "pg_current_wal_lsn",
  "generate_series",
  "generate_subscripts",
  "unnest",
  "json_each",
  "jsonb_each",
  "json_each_text",
  "jsonb_each_text",
  "json_array_elements",
  "jsonb_array_elements",
  "json_array_elements_text",
  "jsonb_array_elements_text",
  "json_object_keys",
  "jsonb_object_keys",
  "regexp_matches",
  "regexp_split_to_table",
  "current_schema",
  "current_schemas",
  "current_database",
  "concat",
  "concat_ws",
  "format",
  "record_out",
  "to_json",
  "to_jsonb",
  "row_to_json",
  "array_to_json",
  "json_build_array",
  "jsonb_build_array",
  "json_build_object",
  "jsonb_build_object",
  "json_agg",
  "jsonb_agg",
  "json_object_agg",
  "jsonb_object_agg",
  "json_to_record",
  "jsonb_to_record",
  "json_to_recordset",
  "jsonb_to_recordset",
  "to_tsquery",
  "plainto_tsquery",
  "phraseto_tsquery",
  "websearch_to_tsquery",
  "to_tsvector",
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

export async function postgresCatalogRead(tx: TransactionSQL, sql: string, mode: ReadMode) {
  const tokens = readTokens(sql, mode);

  if (tokens === undefined) throw catalogReadRefused();
  const names = [...new Set(tokens.filter(isIdentifier).map((token) => token.lower))];

  const candidates = await tx<Array<{ schema: string; name: string; major: number }>>`
    SELECT n.nspname AS schema, c.relname AS name,
      current_setting('server_version_num')::pg_catalog.int4 / 10000 AS major
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE (n.nspname IN ('pg_catalog', 'information_schema', 'pg_toast') OR n.nspname LIKE 'pg_toast_temp_%')
      AND lower(c.relname) = ANY(${names}::pg_catalog.text[])`;

  const candidateNames = new Set(candidates.map((item) => item.name.toLowerCase()));

  return projectCatalog(sql, mode, {
    quote: postgresQuote,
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
      const { schema, name, major } = candidate;

      if (major !== 16 && major !== 17) throw catalogReadRefused();

      return schemaFacts(schema, name, postgresCatalogColumns(schema, name), postgresQuote);
    },
  });
}
