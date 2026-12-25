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

const GrantContext = Schema.Struct({
  activeRoles: Schema.String,
  semantics: Schema.Literals(["literal", "pattern"]),
  casing: Schema.Literals(["sensitive", "folded"]),
});

type GrantContext = typeof GrantContext.Type;

export type WritePreflight = "clear" | "triggers" | "unverified-triggers";

export const unverifiedTriggers = "MySQL trigger access could not be verified";

export const verifyTriggerAccess =
  "Ask a database admin to check this user's direct TRIGGER grants.";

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

function grantScope(statement: string, mode: LexicalMode) {
  const tokens = sqlTokens(statement, mode);
  const on = tokens.findIndex(({ word }) => word === "ON");

  if (on < 0) return undefined;
  const trigger = tokens.slice(1, on).some(({ word }) => word === "TRIGGER" || word === "ALL");
  const verb = tokens[0]?.word;

  if (verb === "REVOKE" && trigger) return { revoked: true } as const;

  if (verb !== "GRANT" || tokens[on + 2]?.word !== "." || tokens[on + 4]?.word !== "TO")
    return undefined;
  const schema = tokens[on + 1]!.raw;
  const table = tokens[on + 3]!.raw;

  return { revoked: false, trigger, schema, table } as const;
}

const grantName = (raw: string) =>
  raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : unquote(raw);

const ascii = /^[\x20-\x7e]*$/;

function schemaLike(name: string, pattern: string) {
  const chars = Array.from(name);
  const singleByte = ascii.test(name);
  let reachable = [true, ...chars.map(() => false)];

  for (const [token, escaped] of pattern.matchAll(/\\([\s\S])|[\s\S]/gu)) {
    // Do not depend on byte versus character matching for a multibyte schema name.
    if (token === "_" && !singleByte) return undefined;
    const next = [token === "%" && reachable[0] === true];

    for (const [i, char] of chars.entries()) {
      next.push(
        token === "%"
          ? next[i] === true || reachable[i + 1] === true
          : reachable[i] === true && (token === "_" || char === (escaped ?? token))
      );
    }

    reachable = next;
  }

  return reachable[chars.length] === true;
}

type SchemaGrant = { schema: string; trigger: boolean };

function grantCase(name: string, casing: GrantContext["casing"], max: number) {
  if (name.length > max) return undefined;

  if (casing === "sensitive") return name;

  return ascii.test(name) ? name.toLowerCase() : undefined;
}

export function directSchemaTriggerGrant(
  database: string,
  grants: ReadonlyArray<SchemaGrant>,
  context: GrantContext
) {
  if (context.activeRoles !== "NONE" || grants.length > 256) return false;
  const name = grantCase(database, context.casing, 128);

  if (name === undefined) return false;
  let found = false;

  // MySQL can select just one overlapping schema grant, rather than merge their privileges.
  for (const { schema, trigger } of grants) {
    const pattern = grantCase(schema, context.casing, 256);

    if (pattern === undefined) return false;
    const matches = context.semantics === "literal" ? name === pattern : schemaLike(name, pattern);

    if (matches === undefined || (matches && !trigger)) return false;
    found ||= matches;
  }

  return found;
}

async function schemaTriggerAccess(tx: TransactionSQL, database: string, grants: SchemaGrant[]) {
  if (!grants.some(({ trigger }) => trigger)) return false;

  const [row] = await tx<unknown[]>`SELECT CURRENT_ROLE() AS activeRoles,
    IF(@@GLOBAL.partial_revokes, 'literal', 'pattern') AS semantics,
    IF(@@GLOBAL.lower_case_table_names = 0, 'sensitive', 'folded') AS casing`;

  return directSchemaTriggerGrant(database, grants, Schema.decodeUnknownSync(GrantContext)(row));
}

async function triggerAccess(tx: TransactionSQL, database: string, mode: LexicalMode) {
  try {
    const rows = Schema.decodeUnknownSync(GrantRows)(
      await tx`SHOW GRANTS FOR CURRENT_USER`.values()
    );

    const grants = rows.flatMap(([grant]) => grantScope(grant, mode) ?? []);
    const direct = grants.filter((grant) => !grant.revoked);

    if (direct.length !== grants.length) return () => false;

    if (direct.some(({ schema, table, trigger }) => trigger && schema === "*" && table === "*"))
      return () => true;

    const schemas = direct.flatMap(({ schema, table, trigger }) =>
      schema !== "*" && table === "*" ? [{ schema: grantName(schema), trigger }] : []
    );

    const schemaTrigger = await schemaTriggerAccess(tx, database, schemas).catch(
      function unknownScope() {
        return false;
      }
    );

    return (table: string) =>
      schemaTrigger ||
      direct.some(
        (grant) =>
          grant.trigger &&
          grant.table !== "*" &&
          grantName(grant.schema) === database &&
          grantName(grant.table) === table
      );
  } catch {
    return () => false;
  }
}

async function mysqlPreflight(
  tx: TransactionSQL,
  sql: string,
  source: DataSource,
  mode: LexicalMode
): Promise<WritePreflight> {
  const queue = mysqlReferences(sql, source, mode);
  const mayInspectTriggers = await triggerAccess(tx, source.database, mode);
  const visited = new Set<string>();
  let hasTriggers = false;
  let verified = true;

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

    if (!mayInspectTriggers(table)) verified = false;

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

  if (!verified) return "unverified-triggers";

  return hasTriggers ? "triggers" : "clear";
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
): Promise<WritePreflight> {
  await guardFunctions(tx, sql, mode, true);

  if (source.engine === "mysql") return mysqlPreflight(tx, sql, source, mode);

  if (!table) {
    const triggers = Schema.decodeUnknownSync(Names)(
      await tx`SELECT evtname::text AS name FROM pg_event_trigger WHERE evtenabled <> 'D'`
    );

    return triggers.length > 0 ? "triggers" : "clear";
  }

  await guardExpressions(tx, table);

  const triggers = Schema.decodeUnknownSync(Names)(
    await tx`WITH RECURSIVE targets(oid) AS (
    SELECT to_regclass(${table.sql})::oid UNION SELECT i.inhrelid FROM pg_inherits i JOIN targets t ON i.inhparent=t.oid)
    SELECT tgname::text AS name FROM pg_trigger WHERE tgrelid IN (SELECT oid FROM targets) AND NOT tgisinternal`
  );

  return triggers.length > 0 ? "triggers" : "clear";
}
