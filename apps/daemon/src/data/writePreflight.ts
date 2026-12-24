/** Inspect triggers under metadata locks before executing any preview statement. */
import type { TransactionSQL } from "bun";
import type { DataSource } from "@polaris/protocol";
import { Schema } from "effect";
import { guardFunctions } from "./functionGuard.ts";
import { sqlTokens, identifier, writeError, refuseCommaJoins } from "./writeSql.ts";
import type { LexicalMode } from "./guard.ts";
import type { WriteTable } from "./writeTable.ts";

const Triggers = Schema.Array(Schema.Struct({ body: Schema.String }));

const Names = Schema.Array(Schema.Struct({ name: Schema.String }));

const GrantRows = Schema.Array(Schema.Tuple([Schema.String]));

const unquote = (s: string) => (s.startsWith("`") ? s.slice(1, -1).replaceAll("``", "`") : s);

const READS = new Set(["UPDATE", "INTO", "FROM", "JOIN", "STRAIGHT_JOIN"]);

const INSERT_MODIFIERS = new Set(["LOW_PRIORITY", "DELAYED", "HIGH_PRIORITY", "IGNORE"]);

const inserts = (tokens: ReturnType<typeof sqlTokens>, i: number) =>
  ["INSERT", "REPLACE"].includes(tokens[i]?.word ?? "") &&
  !["(", "."].includes(tokens[i + 1]?.word ?? "") &&
  tokens[i - 1]?.word !== ".";

function insertTarget(tokens: ReturnType<typeof sqlTokens>, i: number) {
  let at = i + 1;

  while (INSERT_MODIFIERS.has(tokens[at]?.word ?? "")) at++;

  // INTO is inspected in its own right.
  return tokens[at]?.word === "INTO" || tokens[at] === undefined ? undefined : at;
}

const QUERIES = new Set(["SELECT", "WITH", "VALUES", "TABLE"]);

const DDL = new Set(["CREATE", "TEMPORARY", "ALTER", "DROP", "TRUNCATE", "RENAME", "LOCK"]);

/** Where the table read at a FROM, INTO, TABLE… starts; undefined at any other word or a query. */
function tableAt(tokens: ReturnType<typeof sqlTokens>, i: number) {
  const { word } = tokens[i]!;

  if (inserts(tokens, i)) return insertTarget(tokens, i);

  // `INSERT … TABLE t` reads t; `ALTER TABLE t` names the table it changes.
  if (word === "TABLE" ? DDL.has(tokens[i - 1]?.word ?? "") : !READS.has(word)) return undefined;
  let at = i + 1;

  // `FROM (t)` reads t; a query in the brackets has its own FROM or TABLE.
  while (tokens[at]?.raw === "(") at++;
  const table = tokens[at];

  if (table?.raw === "{") throw writeError("ODBC join syntax cannot be previewed.");

  return table === undefined || (at > i + 1 && QUERIES.has(table.word)) ? undefined : at;
}

/** `DELETE FROM a USING v AS a` reads v; the USING of a join or of CONVERT names no table. */
function refuseDeleteUsing(tokens: ReturnType<typeof sqlTokens>) {
  let deleting = false;

  for (const { word } of tokens) {
    if (word === "DELETE") deleting = true;

    if (["JOIN", "STRAIGHT_JOIN", "WHERE", "(", ";"].includes(word)) deleting = false;

    if (word === "USING" && deleting) throw writeError("DELETE … USING cannot be previewed.");
  }
}

function mysqlReferences(sql: string, source: DataSource, mode: LexicalMode) {
  refuseCommaJoins(sql, mode);
  const tokens = sqlTokens(sql, mode);
  refuseDeleteUsing(tokens);

  return tokens.flatMap((_, i) => {
    const at = tableAt(tokens, i);

    if (at === undefined) return [];
    const first = unquote(tokens[at]!.raw);
    const qualified = tokens[at + 1]?.word === ".";

    if (qualified && first !== source.database)
      throw writeError(
        "The statement names a different database.",
        "Select that database as a data source and request approval there."
      );

    return [qualified ? unquote(tokens[at + 2]?.raw ?? "") : first];
  });
}

function triggerGrant(statement: string, mode: LexicalMode) {
  const tokens = sqlTokens(statement, mode);
  const on = tokens.findIndex(({ word }) => word === "ON");

  if (on < 0 || !tokens.slice(1, on).some(({ word }) => word === "TRIGGER" || word === "ALL"))
    return undefined;
  const verb = tokens[0]?.word;

  if (verb === "REVOKE") return { revoked: true } as const;

  if (verb !== "GRANT" || tokens[on + 2]?.word !== "." || tokens[on + 4]?.word !== "TO")
    return undefined;
  const schema = tokens[on + 1]!.raw;
  const table = tokens[on + 3]!.raw;

  return { revoked: false, schema, table } as const;
}

async function triggerAccess(tx: TransactionSQL, mode: LexicalMode) {
  const rows = Schema.decodeUnknownSync(GrantRows)(await tx`SHOW GRANTS FOR CURRENT_USER`.values());
  const grants = rows.flatMap(([grant]) => triggerGrant(grant, mode) ?? []);
  const revoked = grants.some((grant) => grant.revoked);

  return (schema: string, table: string) =>
    !revoked &&
    grants.some(
      (grant) =>
        !grant.revoked &&
        (grant.schema === "*" || unquote(grant.schema) === schema) &&
        (grant.table === "*" || unquote(grant.table) === table)
    );
}

async function mysqlPreflight(
  tx: TransactionSQL,
  sql: string,
  source: DataSource,
  mode: LexicalMode
) {
  const queue = mysqlReferences(sql, source, mode);
  const mayInspectTriggers = await triggerAccess(tx, mode);
  const visited = new Set<string>();
  let hasTriggers = false;

  for (const table of queue) {
    if (visited.has(table)) continue;
    visited.add(table);

    if (visited.size > 100)
      throw writeError("The write's trigger dependencies exceed the inspection limit.");
    await tx.unsafe(
      `SELECT * FROM ${identifier(source.database, "mysql")}.${identifier(table, "mysql")} LIMIT 0`
    );

    const tables = Schema.decodeUnknownSync(Names)(
      await tx`SELECT TABLE_NAME AS name FROM information_schema.TABLES
      WHERE TABLE_SCHEMA=${source.database} AND TABLE_NAME=${table} AND ENGINE='InnoDB'`
    );

    if (!tables.length)
      throw writeError("Every table touched by a write or its triggers must use InnoDB.");

    if (!mayInspectTriggers(source.database, table))
      throw writeError(
        "Polaris can't verify that this MySQL user can see all triggers on a table the write touches.",
        "Use a database user with a direct TRIGGER grant on the touched tables, or run the write in your database client."
      );

    const triggers = Schema.decodeUnknownSync(Triggers)(
      await tx`SELECT ACTION_STATEMENT AS body FROM information_schema.TRIGGERS
      WHERE EVENT_OBJECT_SCHEMA=${source.database} AND EVENT_OBJECT_TABLE=${table}`
    );

    hasTriggers ||= triggers.length > 0;

    for (const trigger of triggers) {
      await guardFunctions(tx, trigger.body, mode, true);
      queue.push(...mysqlReferences(trigger.body, source, mode));
    }
  }

  return hasTriggers;
}

async function guardExpressions(tx: TransactionSQL, table: WriteTable) {
  const functions = Schema.decodeUnknownSync(Names)(
    await tx`WITH RECURSIVE targets(oid) AS (
    SELECT to_regclass(${table.sql})::oid UNION SELECT i.inhrelid FROM pg_inherits i JOIN targets t ON i.inhparent=t.oid)
    SELECT p.proname::text AS name FROM pg_depend d JOIN pg_proc p ON p.oid=d.refobjid
      JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE d.refclassid='pg_proc'::regclass AND n.nspname <> 'pg_catalog' AND (
      (d.classid='pg_attrdef'::regclass AND d.objid IN (SELECT oid FROM pg_attrdef WHERE adrelid IN (SELECT oid FROM targets))) OR
      (d.classid='pg_constraint'::regclass AND d.objid IN (SELECT oid FROM pg_constraint WHERE conrelid IN (SELECT oid FROM targets))) OR
      (d.classid='pg_rewrite'::regclass AND d.objid IN (SELECT oid FROM pg_rewrite WHERE ev_class IN (SELECT oid FROM targets))) OR
      (d.classid='pg_policy'::regclass AND d.objid IN (SELECT oid FROM pg_policy WHERE polrelid IN (SELECT oid FROM targets))) OR
      (d.classid='pg_class'::regclass AND d.objid IN (SELECT indexrelid FROM pg_index WHERE indrelid IN (SELECT oid FROM targets))))`
  );

  if (functions.length)
    throw writeError(
      "The table's expressions call non-built-in functions.",
      "Use the app's own code for this write."
    );
}

export async function writePreflight(
  tx: TransactionSQL,
  source: DataSource,
  table: WriteTable | undefined,
  sql: string,
  mode: LexicalMode
) {
  await guardFunctions(tx, sql, mode, true);

  if (source.engine === "mysql") return mysqlPreflight(tx, sql, source, mode);

  if (!table) {
    const triggers = Schema.decodeUnknownSync(Names)(
      await tx`SELECT evtname::text AS name FROM pg_event_trigger WHERE evtenabled <> 'D'`
    );

    return triggers.length > 0;
  }

  await guardExpressions(tx, table);

  const triggers = Schema.decodeUnknownSync(Names)(
    await tx`WITH RECURSIVE targets(oid) AS (
    SELECT to_regclass(${table.sql})::oid UNION SELECT i.inhrelid FROM pg_inherits i JOIN targets t ON i.inhparent=t.oid)
    SELECT tgname::text AS name FROM pg_trigger WHERE tgrelid IN (SELECT oid FROM targets) AND NOT tgisinternal`
  );

  return triggers.length > 0;
}
