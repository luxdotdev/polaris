/** The tables and views an agent's read touched, listed on its own transaction for redaction. */
import type { SQL } from "bun";
import { Array as Arrays, Schema } from "effect";
import { functionCalls, type LexicalMode } from "./guard.ts";
import { isIdentifier } from "./readShape.ts";
import { readTokens, type ReadMode } from "./readTokens.ts";
import { Credentials, type ReadCatalog, type ReadRelation } from "./readVisibility.ts";
import { credentialColumn } from "./writeRedaction.ts";

const PostgresRows = Schema.Array(
  Schema.Struct({
    id: Schema.NumberFromString,
    schema: Schema.String,
    name: Schema.String,
    child: Schema.Boolean,
    columns: Schema.fromJsonString(
      Schema.Array(Schema.Struct({ name: Schema.String, number: Schema.Int }))
    ),
    definition: Schema.NullOr(Schema.String),
  })
);

/** Lower-case names the SQL uses; undefined when it can't be split. */
const namesIn = (sql: string, mode: ReadMode) =>
  readTokens(sql, mode)
    ?.filter(isIdentifier)
    .map((token) => token.lower) ?? [];

/** Names the statement uses, and those the views it uses are defined with. */
const reachedNames = (
  sql: string,
  mode: ReadMode,
  relations: ReadonlyArray<ReadRelation>
): ReadonlySet<string> => {
  const names = new Set(namesIn(sql, mode));
  const pending = new Set(relations.filter((relation) => relation.definition !== undefined));

  for (let size = -1; size !== pending.size;) {
    size = pending.size;

    for (const view of pending)
      if (names.has(view.name.toLowerCase())) {
        pending.delete(view);

        for (const name of namesIn(view.definition!, mode)) names.add(name);
      }
  }

  return names;
};

const SYSTEM = new Set(["pg_catalog", "information_schema"]);

/**
 * PostgreSQL keeps a lock on every table a statement reads until the transaction ends, those behind
 * views and functions too. A function may have read any with credentials: one no name explains, or
 * all of them when the statement or a view calls a function of the user's own.
 */
export async function postgresRelations(
  tx: SQL,
  sql: string,
  mode: LexicalMode
): Promise<ReadCatalog> {
  const rows = Schema.decodeUnknownSync(PostgresRows)(
    await tx`
      SELECT c.oid::pg_catalog.text AS id, n.nspname AS schema, c.relname AS name,
        EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid = c.oid) AS child,
        (SELECT coalesce(pg_catalog.json_agg(pg_catalog.json_build_object(
            'name', a.attname, 'number', a.attnum)), '[]')::pg_catalog.text
          FROM pg_catalog.pg_attribute a
          WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
        CASE WHEN c.relkind IN ('v', 'm') THEN pg_catalog.pg_get_viewdef(c.oid) END AS definition
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'v', 'm', 'f', 'p') AND c.oid IN (
        SELECT l.relation FROM pg_catalog.pg_locks l
        WHERE l.pid = pg_catalog.pg_backend_pid() AND l.locktype = 'relation')`
  );

  const relations = rows.map(({ definition, ...row }) => ({
    ...row,
    ...(definition === null ? undefined : { definition }),
  }));

  const reached = reachedNames(sql, mode, relations);
  const credentials = new Credentials({ relations }, mode);

  const secret = relations.filter(
    (relation) => !SYSTEM.has(relation.schema) && credentials.of(relation).size > 0
  );

  const hiddenReads =
    secret.some((relation) => !relation.child && !reached.has(relation.name.toLowerCase())) ||
    (secret.length > 0 && (await callsOwnFunction(tx, [...reached])));

  const dotted = (readTokens(sql, mode) ?? []).flatMap((token, i, tokens) =>
    isIdentifier(token) && tokens[i - 1]?.lower === "." ? [token.lower] : []
  );

  return { relations, hiddenReads, rowFunctions: await rowFunctions(tx, dotted) };
}

const Names = Schema.Array(Schema.Struct({ name: Schema.String }));

/** Whether a name is a function that neither PostgreSQL nor an extension supplies. */
async function callsOwnFunction(tx: SQL, names: ReadonlyArray<string>) {
  const rows = Schema.decodeUnknownSync(Names)(
    await tx`
      SELECT p.proname AS name FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE lower(p.proname) = ANY(${[...names]}::pg_catalog.text[])
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
          WHERE d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND d.objid = p.oid
            AND d.deptype = 'e')
      LIMIT 1`
  );

  return rows.length > 0;
}

/** `alias.name` calls a function of one row when the table has no such column; `count` is harmless. */
async function rowFunctions(tx: SQL, names: ReadonlyArray<string>) {
  if (names.length === 0) return [];

  const rows = Schema.decodeUnknownSync(Names)(
    await tx`
      SELECT DISTINCT p.proname AS name FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_type t ON t.oid = p.proargtypes[0]
      WHERE p.proname = ANY(${[...new Set(names)]}::pg_catalog.text[]) AND p.proname <> 'count'
        AND p.pronargs >= 1 AND p.pronargs - p.pronargdefaults <= 1
        AND (t.typtype = 'c' OR t.typname IN ('record', 'any', 'anyelement', 'anynonarray',
          'anycompatible', 'anycompatiblenonarray'))`
  );

  return rows.map((row) => row.name);
}

const MysqlColumns = Schema.Array(
  Schema.Struct({
    schema_name: Schema.String,
    table_name: Schema.String,
    column_name: Schema.String,
    definition: Schema.NullOr(Schema.String),
  })
);

const Routines = Schema.Array(
  Schema.Struct({ schema_name: Schema.String, definition: Schema.NullOr(Schema.String) })
);

const marks = (values: ReadonlyArray<string>) => values.map(() => "?").join(",");

/** One relation per table from its column rows; a definition the user may not read is empty. */
const mysqlGrouped = (rows: typeof MysqlColumns.Type) =>
  Object.entries(Arrays.groupBy(rows, (row) => `${row.schema_name}\0${row.table_name}`)).map(
    ([key, columns]) => {
      const { schema_name: schema, table_name: name, definition } = columns[0];

      const relation: ReadRelation = {
        schema,
        name,
        columns: columns.map((column) => ({ name: column.column_name })),
        ...(definition === null || definition === "" ? undefined : { definition }),
      };

      return [key, relation] as const;
    }
  );

/** How deep views and functions are followed; past it a read counts as reaching a credential. */
const DEPTH = 8;

interface Reached {
  readonly relations: ReadonlyMap<string, ReadRelation>;
  /** The SQL given and that of the views it uses. */
  readonly texts: ReadonlyArray<string>;
  readonly cut: boolean;
}

/** The tables and views some SQL names, and those the views are made of. */
async function reach(
  tx: SQL,
  sql: ReadonlyArray<string>,
  schemas: ReadonlyArray<string>,
  mode: LexicalMode
): Promise<Reached> {
  const relations = new Map<string, ReadRelation>();
  const asked = new Set<string>();
  const texts = [...sql];

  for (let depth = 0, from = 0; from < texts.length; depth++) {
    if (depth === DEPTH) return { relations, texts, cut: true };

    const names = [...new Set(texts.slice(from).flatMap((text) => namesIn(text, mode)))].filter(
      // MySQL's catalog holds no name past U+FFFF, and comparing one is an error.
      (name) => !asked.has(name) && !/[\u{10000}-\u{10ffff}]/u.test(name)
    );

    from = texts.length;

    if (names.length === 0) break;

    for (const name of names) asked.add(name);

    const within = [...asked, ...schemas];

    const rows = Schema.decodeUnknownSync(MysqlColumns)(
      await tx.unsafe(
        `SELECT CAST(c.TABLE_SCHEMA AS CHAR) AS schema_name, CAST(c.TABLE_NAME AS CHAR) AS table_name,
          CAST(c.COLUMN_NAME AS CHAR) AS column_name, CAST(v.VIEW_DEFINITION AS CHAR) AS definition
        FROM information_schema.COLUMNS c
        LEFT JOIN information_schema.VIEWS v
          ON v.TABLE_SCHEMA = c.TABLE_SCHEMA AND v.TABLE_NAME = c.TABLE_NAME
        WHERE LOWER(c.TABLE_NAME) IN (${marks(names)})
          AND (c.TABLE_SCHEMA = DATABASE() OR LOWER(c.TABLE_SCHEMA) IN (${marks(within)}))`,
        [...names, ...within]
      )
    );

    for (const [key, relation] of mysqlGrouped(rows)) {
      relations.set(key, relation);

      if (relation.definition !== undefined) texts.push(relation.definition);
    }
  }

  return { relations, texts, cut: false };
}

/** MySQL lists no locks to a reader, so tables are found by name, a view's from its definition. */
export async function mysqlRelations(
  tx: SQL,
  sql: string,
  mode: LexicalMode
): Promise<ReadCatalog> {
  const { relations, texts, cut } = await reach(tx, [sql], [], mode);

  return {
    relations: [...relations.values()],
    hiddenReads: cut || (await routineReads(tx, texts, mode)),
  };
}

/**
 * Whether a stored function the SQL calls, or one that calls, reads a credential or can't be read.
 * What a function declares (`NO SQL`) isn't checked by MySQL, so it isn't trusted here.
 */
async function routineReads(tx: SQL, sql: ReadonlyArray<string>, mode: LexicalMode) {
  const asked = new Set<string>();
  let texts = sql;

  for (let depth = 0; depth < DEPTH; depth++) {
    const calls = [
      ...new Set(
        texts.flatMap((text) => functionCalls(text, mode).map((call) => call.name.toLowerCase()))
      ),
    ].filter((name) => !asked.has(name));

    if (calls.length === 0) return false;

    for (const name of calls) asked.add(name);

    const rows = Schema.decodeUnknownSync(Routines)(
      await tx.unsafe(
        `SELECT CAST(ROUTINE_SCHEMA AS CHAR) AS schema_name,
          CAST(ROUTINE_DEFINITION AS CHAR) AS definition
        FROM information_schema.ROUTINES
        WHERE ROUTINE_TYPE = 'FUNCTION' AND LOWER(ROUTINE_NAME) IN (${marks(calls)})`,
        calls
      )
    );

    if (rows.length === 0) return false;
    const bodies = rows.flatMap(({ definition }) => (definition === null ? [] : [definition]));

    if (bodies.length < rows.length || bodies.some((body) => namesSecret(body, mode))) return true;

    const schemas = rows.map((row) => row.schema_name.toLowerCase());
    const reached = await reach(tx, bodies, schemas, mode);
    const behind = [...reached.relations.values()];
    const credentials = new Credentials({ relations: behind }, mode);

    if (reached.cut || behind.some((relation) => credentials.of(relation).size > 0)) return true;
    texts = reached.texts;
  }

  return true;
}

/** The SQL names a credential column, or can't be split. */
const namesSecret = (sql: string, mode: LexicalMode) =>
  readTokens(sql, mode)?.some((token) => credentialColumn(token.lower)) ?? true;
