/** The tables and views an agent's read touched, listed on its own transaction for redaction. */
import type { SQL } from "bun";
import { Array as Arrays, Schema } from "effect";
import {
  bodyRefs,
  bodyTables,
  doubtedTables,
  markClosed,
  NEEDS_ROUTINES,
  unreadViews,
  unseenIn,
  type Body,
  type Closed,
} from "./closedViews.ts";
import { functionCalls, type LexicalMode } from "./guard.ts";
import { partialTables, type PartialTables } from "./partialTables.ts";
import { isIdentifier, symbol, word } from "./readShape.ts";
import { readTokens, type ReadMode } from "./readTokens.ts";
import { Credentials, type ReadCatalog, type ReadRelation } from "./readVisibility.ts";
import { routineKey, storedCalls } from "./storedCalls.ts";
import { credentialColumn } from "./writeRedaction.ts";
import { foldMysql, mysqlCatalogColumns, mysqlSystemSchema } from "./mysqlCatalogFacts.ts";
import { postgresSystemSchema } from "./postgresCatalogFacts.ts";

const PostgresRows = Schema.Array(
  Schema.Struct({
    id: Schema.NumberFromString,
    schema: Schema.String,
    name: Schema.String,
    child: Schema.Boolean,
    stored: Schema.Boolean,
    columns: Schema.fromJsonString(
      Schema.Array(
        Schema.Struct({
          name: Schema.String,
          number: Schema.Int,
          generated: Schema.optionalKey(Schema.NullOr(Schema.String)),
        })
      )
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

function postgresCatalogViews(relations: typeof PostgresRows.Type, mode: LexicalMode) {
  const system = new Set(
    relations
      .filter(({ schema }) => postgresSystemSchema(schema))
      .map(({ name }) => name.toLowerCase())
  );

  return relations.some(
    ({ schema, definition }) =>
      definition !== null &&
      !postgresSystemSchema(schema) &&
      namesIn(definition, mode).some((name) => system.has(name) || postgresSystemSchema(name))
  );
}

/**
 * PostgreSQL keeps a lock on every table a statement reads until the transaction ends, those behind
 * views and functions too. A function may have read any with credentials: one no name explains, or
 * all of them when the statement or a view calls a function of the user's own. A materialized view
 * locks nothing behind it, so what it was made from comes from its rule's dependencies.
 */
export async function postgresRelations(
  tx: SQL,
  sql: string,
  mode: LexicalMode
): Promise<ReadCatalog> {
  const rows = Schema.decodeUnknownSync(PostgresRows)(
    await tx`
      WITH RECURSIVE touched(oid) AS (
        SELECT l.relation FROM pg_catalog.pg_locks l
        WHERE l.pid = pg_catalog.pg_backend_pid() AND l.locktype = 'relation'
        UNION
        SELECT d.refobjid FROM touched t
        JOIN pg_catalog.pg_rewrite r ON r.ev_class = t.oid
        JOIN pg_catalog.pg_depend d ON d.objid = r.oid
          AND d.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass
          AND d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass)
      SELECT c.oid::pg_catalog.text AS id, n.nspname AS schema, c.relname AS name,
        EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid = c.oid) AS child,
        (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'name', a.attname, 'number', a.attnum) || CASE WHEN a.attgenerated <> '' THEN
            pg_catalog.jsonb_build_object('generated', CASE WHEN NOT c.relhassubclass
              THEN pg_catalog.pg_get_expr(g.adbin, g.adrelid) END) ELSE '{}'::pg_catalog.jsonb END),
          '[]')::pg_catalog.text FROM pg_catalog.pg_attribute a
          LEFT JOIN pg_catalog.pg_attrdef g ON g.adrelid = a.attrelid AND g.adnum = a.attnum
          WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
        c.relkind = 'm' AS stored,
        CASE WHEN c.relkind IN ('v', 'm') THEN pg_catalog.pg_get_viewdef(c.oid) END AS definition
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'v', 'm', 'f', 'p') AND c.oid IN (SELECT t.oid FROM touched t)`
  );

  const relations = rows.map(({ definition, ...row }) => ({
    ...row,
    ...(definition === null || postgresSystemSchema(row.schema) ? undefined : { definition }),
  }));

  const reached = reachedNames(sql, mode, relations);
  const credentials = new Credentials({ relations }, mode);

  const secret = relations.filter(
    (relation) => !postgresSystemSchema(relation.schema) && credentials.of(relation).size > 0
  );

  const hiddenReads =
    secret.some((relation) => !relation.child && !reached.has(relation.name.toLowerCase())) ||
    ((secret.length > 0 || relations.some((relation) => relation.stored)) &&
      (await callsOwnFunction(tx, [...reached])));

  const dotted = (readTokens(sql, mode) ?? []).flatMap((token, i, tokens) =>
    isIdentifier(token) && tokens[i - 1]?.lower === "." ? [token.lower] : []
  );

  return {
    relations,
    hiddenReads,
    catalogView: postgresCatalogViews(rows, mode),
    rowFunctions: await rowFunctions(tx, dotted),
  };
}

const Ids = Schema.Array(Schema.Struct({ id: Schema.NumberFromString }));

/** Which of these OIDs are tables and not views, for a read whose tables couldn't be listed. */
export async function postgresTables(tx: SQL, ids: ReadonlyArray<number>) {
  const rows = Schema.decodeUnknownSync(Ids)(
    await tx`
      SELECT c.oid::pg_catalog.text AS id FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p') AND c.oid::pg_catalog.text = ANY(${ids.map(String)}::pg_catalog.text[])
        AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
        AND n.nspname NOT LIKE 'pg_toast_temp_%'
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
          WHERE a.attrelid = c.oid AND a.attgenerated <> '')`
  );

  return rows.map((row) => row.id);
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

/** What the MySQL catalog reads need of a connection. */
export interface CatalogReader {
  readonly unsafe: (
    sql: string,
    params: string[]
  ) => PromiseLike<ReadonlyArray<Readonly<Record<string, string | null>>>>;
}

const MysqlColumns = Schema.Array(
  Schema.Struct({
    schema_name: Schema.String,
    table_name: Schema.String,
    column_name: Schema.String,
    extra: Schema.optionalKey(Schema.String),
    generation_expression: Schema.optionalKey(Schema.NullOr(Schema.String)),
    table_type: Schema.NullOr(Schema.String),
    definition: Schema.NullOr(Schema.String),
  })
);

const Routines = Schema.Array(
  Schema.Struct({
    schema_name: Schema.String,
    name: Schema.String,
    type: Schema.Literals(["FUNCTION", "PROCEDURE"]),
    sql_mode: Schema.String,
    definition: Schema.NullOr(Schema.String),
  })
);

const marks = (values: ReadonlyArray<string>) => values.map(() => "?").join(",");

/**
 * One relation per table from its column rows. A view whose definition the user may not read has an
 * empty one, in MySQL and MariaDB; a table has none, and only its type tells the two apart.
 */
const mysqlGrouped = (rows: typeof MysqlColumns.Type) =>
  Object.entries(Arrays.groupBy(rows, (row) => `${row.schema_name}\0${row.table_name}`)).map(
    ([key, columns]) => {
      const { schema_name: schema, table_name: name, table_type: type, definition } = columns[0];

      if (mysqlSystemSchema(schema)) {
        const facts = mysqlCatalogColumns(schema, name);

        const restricted: ReadRelation = {
          schema,
          name,
          columns: (facts ?? []).map((name) => ({ name })),
        };

        return [key, restricted] as const;
      }

      const unread = definition === null || definition === "";

      const relation: ReadRelation = {
        schema,
        name,
        columns: columns.map((column) => ({
          name: column.column_name,
          explicitOnly: column.extra?.toUpperCase().split(" ").includes("INVISIBLE") === true,
          ...(/\b(?:stored|virtual) generated\b/i.test(column.extra ?? "")
            ? { generated: column.generation_expression ?? null }
            : undefined),
        })),
        ...(unread ? undefined : { definition }),
        ...(unread && (type === null || type === "VIEW") ? { closed: true } : undefined),
      };

      return [key, relation] as const;
    }
  );

/** How deep views and functions are followed; past it a read counts as reaching a credential. */
const DEPTH = 8;

interface SqlText {
  readonly text: string;
  readonly mode: LexicalMode;
}

interface ViewText extends SqlText {
  readonly schema: string;
}

interface Reached {
  readonly relations: ReadonlyMap<string, ReadRelation>;
  /** The definitions of the views it uses. */
  readonly views: ReadonlyArray<ViewText>;
  readonly cut: boolean;
}

/** The tables and views some SQL names, and those the views are made of. */
async function reach(
  tx: CatalogReader,
  sql: ReadonlyArray<SqlText>,
  schemas: ReadonlyArray<string>,
  mode: LexicalMode
): Promise<Reached> {
  const relations = new Map<string, ReadRelation>();
  const asked = new Set<string>();
  const texts = [...sql];
  const views: ViewText[] = [];

  for (let depth = 0, from = 0; from < texts.length; depth++) {
    if (depth === DEPTH) return { relations, views, cut: true };

    const names = [
      ...new Set(texts.slice(from).flatMap((item) => namesIn(item.text, item.mode).map(foldMysql))),
    ].filter(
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
          CAST(c.COLUMN_NAME AS CHAR) AS column_name, CAST(c.EXTRA AS CHAR) AS extra,
          CAST(c.GENERATION_EXPRESSION AS CHAR) AS generation_expression,
          CAST(t.TABLE_TYPE AS CHAR) AS table_type,
          CAST(v.VIEW_DEFINITION AS CHAR) AS definition
        FROM information_schema.COLUMNS c
        LEFT JOIN information_schema.TABLES t
          ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
        LEFT JOIN information_schema.VIEWS v
          ON v.TABLE_SCHEMA = c.TABLE_SCHEMA AND v.TABLE_NAME = c.TABLE_NAME
        WHERE LOWER(c.TABLE_NAME) IN (${marks(names)})
          AND (c.TABLE_SCHEMA = DATABASE() OR LOWER(c.TABLE_SCHEMA) IN (${marks(within)}))
        ORDER BY BINARY c.TABLE_SCHEMA, BINARY c.TABLE_NAME, c.ORDINAL_POSITION`,
        [...names, ...within]
      )
    );

    for (const [key, relation] of mysqlGrouped(rows)) {
      relations.set(key, relation);

      if (relation.definition === undefined) continue;
      const view = { schema: relation.schema ?? "", text: relation.definition, mode };
      texts.push(view);
      views.push(view);
    }
  }

  return { relations, views, cut: false };
}

const traced = async (
  relations: ReadonlyArray<ReadRelation>,
  partial: PartialTables,
  mode: LexicalMode
) => markClosed(relations, await partial(doubtedTables(relations, mode)), mode);

/** MySQL lists no locks to a reader, so tables are found by name, a view's from its definition. */
export async function mysqlRelations(
  tx: CatalogReader,
  sql: string,
  mode: LexicalMode,
  schema?: string
): Promise<ReadCatalog> {
  const statement = { text: sql, mode };
  const reached = await reach(tx, [statement], [], mode);
  const { relations, views, cut } = reached;
  const partial = partialTables(tx, mode);
  const marked = await traced([...relations.values()], partial, mode);
  const calls = cut ? READS_CREDENTIAL : await routineReads(tx, statement, views, partial);

  const { reads, unchecked } = await catalogsReached(tx, statement, reached, schema);

  const catalog = {
    relations: marked.relations,
    catalogView: reads || unchecked.length > 0,
    ...(reads ? undefined : { unchecked }),
    hiddenReads: calls.credential,
    closedReads: calls.closed.length > 0,
    closed: [...marked.closed, ...calls.closed],
  };

  return schema === undefined ? catalog : { ...catalog, schema };
}

/** Whether a view's definition, which the server wrote with every schema, names a system one. */
const readsMysqlCatalog = ({ text, mode }: SqlText) =>
  readTokens(text, mode)?.some((token) => isIdentifier(token) && mysqlSystemSchema(token.lower)) ??
  true;

/**
 * Whether a routine's text reads a table of a system schema, which one stored there names alone; a
 * call to one of its functions is followed.
 */
const bodyReadsCatalog = (body: RoutineBody) =>
  bodyRefs(body).some((ref) => mysqlSystemSchema(ref.schema)) ||
  (readTokens(body.text, body.mode)?.some(
    (token, i, tokens) =>
      isIdentifier(token) &&
      mysqlSystemSchema(token.lower) &&
      symbol(tokens[i + 1], ".") &&
      !symbol(tokens[i + 3], "(")
  ) ??
    true);

type RoutineType = (typeof Routines.Type)[number]["type"];

/** A `routineKey` with its type: a function and a procedure may share a name. */
const typedKey = (type: RoutineType, key: string) => `${type}\0${key}`;

/** The routines a text calls that aren't MySQL's own, by `typedKey`; `CALL` without brackets too. */
const routineCalls = ({ text, schema, mode }: ViewText, writer: "server" | "person") => {
  const tokens = readTokens(text, mode) ?? [];

  const called = tokens.flatMap((token, i) => {
    if (!word(token, "call")) return [];
    const qualified = symbol(tokens[i + 2], ".");
    const name = tokens[qualified ? i + 3 : i + 1];

    if (name === undefined || !isIdentifier(name)) return [];

    const key = routineKey(qualified ? tokens[i + 1]!.lower : schema, name.lower);

    return [typedKey("PROCEDURE", key)];
  });

  return [
    ...called,
    ...storedCalls(tokens, schema, writer, mode).map((key) => typedKey("FUNCTION", key)),
  ];
};

/** What a statement reaches of the system schemas; `unchecked` may reach them, and can't be read. */
interface CatalogsReached {
  readonly reads: boolean;
  readonly unchecked: ReadonlyArray<Closed>;
}

const READS_CATALOG: CatalogsReached = { reads: true, unchecked: [] };

const NONE: ReadonlySet<string> = new Set();

/** The views and tables behind these texts that this user can't read or isn't shown. */
const unreadBehind = ({ relations, views }: Reached, bodies: ReadonlyArray<RoutineBody>) => {
  const listed = [...relations.values()];

  return [
    ...unreadViews(listed),
    ...[...views, ...bodies].flatMap((source) => unseenIn(source, listed, NONE)),
  ];
};

/** The routines asked for and listed so far, by `typedKey`. */
interface Followed {
  readonly asked: Set<string>;
  readonly listed: Set<string>;
}

/** The routines that a statement (`direct`), and the views and bodies `behind` it, start for the first time. */
const routinesStarted = async (
  tx: CatalogReader,
  direct: ReadonlyArray<string>,
  behind: ReadonlyArray<string>,
  { asked, listed }: Followed,
  mode: LexicalMode
) => {
  const calls = [...new Set([...direct, ...behind])].filter((call) => !asked.has(call));

  for (const call of calls) asked.add(call);
  const rows = calls.length === 0 ? [] : await routinesCalled(tx, calls);

  for (const row of rows) listed.add(typedKey(row.type, routineKey(row.schema_name, row.name)));
  const bodies = rows.flatMap((row) => routineBody(row, mode));

  // MySQL itself refuses a statement that calls a routine this user may not run.
  return {
    bodies,
    unread: bodies.length < rows.length || behind.some((call) => !listed.has(call)),
  };
};

/** Whether a statement, its views or a routine they start reads a catalog, itself or through others. */
async function catalogsReached(
  tx: CatalogReader,
  statement: SqlText,
  first: Reached,
  schema = ""
): Promise<CatalogsReached> {
  const followed: Followed = { asked: new Set(), listed: new Set() };
  const unchecked: Closed[] = [];
  let direct = routineCalls({ ...statement, schema }, "person");
  let reached = first;
  let bodies: ReadonlyArray<RoutineBody> = [];

  for (let depth = 0; depth < DEPTH; depth++) {
    if (reached.cut || reached.views.some(readsMysqlCatalog)) return READS_CATALOG;
    unchecked.push(...unreadBehind(reached, bodies));

    const behind = [
      ...reached.views.flatMap((view) => routineCalls(view, "server")),
      ...bodies.flatMap((body) => routineCalls(body, "person")),
    ];

    const started = await routinesStarted(tx, direct, behind, followed, statement.mode);
    [bodies, direct] = [started.bodies, []];

    if (bodies.some(bodyReadsCatalog)) return READS_CATALOG;

    if (started.unread) unchecked.push(NEEDS_ROUTINES);

    if (bodies.length === 0) return { reads: false, unchecked };
    const schemas = bodies.map((body) => body.schema);
    reached = await reach(tx, bodies, schemas, statement.mode);
  }

  return READS_CATALOG;
}

const ROUTINES = `SELECT LOWER(CAST(ROUTINE_SCHEMA AS CHAR)) AS schema_name,
    LOWER(CAST(ROUTINE_NAME AS CHAR)) AS name, CAST(ROUTINE_TYPE AS CHAR) AS type, CAST(SQL_MODE AS CHAR) AS sql_mode,
    CAST(ROUTINE_DEFINITION AS CHAR) AS definition
  FROM information_schema.ROUTINES`;

/** The stored functions with these names that the user may see. */
const functionsNamed = async (tx: CatalogReader, names: ReadonlyArray<string>) =>
  Schema.decodeUnknownSync(Routines)(
    await tx.unsafe(
      `${ROUTINES} WHERE ROUTINE_TYPE = 'FUNCTION' AND LOWER(ROUTINE_NAME) IN (${marks(names)})`,
      [...names]
    )
  );

/** The routines with these `typedKey`s that the user may see; no schema is the connection's own. */
const routinesCalled = async (tx: CatalogReader, calls: ReadonlyArray<string>) =>
  Schema.decodeUnknownSync(Routines)(
    await tx.unsafe(
      `${ROUTINES} WHERE ${calls
        .map(
          () =>
            "(ROUTINE_TYPE = ? AND LOWER(ROUTINE_SCHEMA) = LOWER(COALESCE(NULLIF(?, ''), DATABASE())) AND LOWER(ROUTINE_NAME) = ?)"
        )
        .join(" OR ")}`,
      calls.flatMap((call) => call.split("\0"))
    )
  );

/** A routine's text; none when this user may run it and not read it. */
const routineBody = (
  { schema_name: schema, sql_mode: sqlMode, definition: text }: (typeof Routines.Type)[number],
  { version }: LexicalMode
): ReadonlyArray<RoutineBody> =>
  text === null ? [] : [{ schema, text, mode: { engine: "mysql", sqlMode, version } }];

interface RoutineReads {
  readonly credential: boolean;
  /** What the functions read that can't be traced. */
  readonly closed: ReadonlyArray<Closed>;
}

const READS_CREDENTIAL: RoutineReads = { credential: true, closed: [] };

type RoutineBody = Body & SqlText;

const callsIn = ({ text, schema, mode }: ViewText, writer: "server" | "person") =>
  storedCalls(readTokens(text, mode) ?? [], schema, writer, mode);

/** The functions' reads of tables: a credential column, or something that can't be traced. */
const bodyReads = async (
  bodies: ReadonlyArray<RoutineBody>,
  reached: Reached,
  partial: PartialTables,
  mode: LexicalMode
): Promise<RoutineReads> => {
  const { relations, closed } = await traced([...reached.relations.values()], partial, mode);
  const credentials = new Credentials({ relations }, mode);

  const credential =
    reached.cut ||
    relations.some(({ schema }) => schema !== undefined && mysqlSystemSchema(schema)) ||
    relations.some(
      (relation) =>
        relation.closed !== true &&
        (credentials.of(relation).size > 0 ||
          // The user may see only some of a view's columns, and a function takes any.
          (relation.definition !== undefined &&
            credentials.spreads(readTokens(relation.definition, mode) ?? [])))
    );

  if (credential) return READS_CREDENTIAL;
  const keptBack = await partial(bodies.flatMap((body) => bodyTables(body, relations)));

  return {
    credential,
    closed: [...closed, ...bodies.flatMap((body) => unseenIn(body, relations, keptBack))],
  };
};

/**
 * Whether a stored function the SQL calls, or one that calls, reads a credential or can't be read.
 * What a function declares (`NO SQL`) isn't checked by MySQL, so it isn't trusted here.
 */
async function routineReads(
  tx: CatalogReader,
  statement: SqlText,
  used: ReadonlyArray<ViewText>,
  partial: PartialTables
): Promise<RoutineReads> {
  const { mode } = statement;
  const asked = new Set<string>();
  const listed = new Set<string>();
  const closed: Closed[] = [];
  let bodies: ReadonlyArray<RoutineBody> = [];
  let views = used;

  for (let depth = 0; depth < DEPTH; depth++) {
    const calls = [statement, ...bodies, ...views].flatMap((source) =>
      functionCalls(source.text, source.mode)
    );

    const names = [...new Set(calls.map((call) => call.name.toLowerCase()))].filter(
      (name) => !asked.has(name)
    );

    for (const name of names) asked.add(name);
    const rows = names.length === 0 ? [] : await functionsNamed(tx, names);

    for (const row of rows) listed.add(routineKey(row.schema_name, row.name));

    const stored = [
      ...views.flatMap((view) => callsIn(view, "server")),
      ...bodies.flatMap((body) => callsIn(body, "person")),
    ];

    // One that isn't listed is there, but closed to this user.
    if (stored.some((call) => !listed.has(call))) return READS_CREDENTIAL;

    if (rows.length === 0) return { credential: false, closed };

    bodies = rows.flatMap((row) => routineBody(row, mode));

    if (bodies.length < rows.length || bodies.some(opaque)) return READS_CREDENTIAL;

    const schemas = rows.map((row) => row.schema_name);
    const reached = await reach(tx, bodies, schemas, mode);
    const reads = await bodyReads(bodies, reached, partial, mode);

    if (reads.credential) return READS_CREDENTIAL;
    closed.push(...reads.closed);
    views = reached.views;
  }

  return READS_CREDENTIAL;
}

/** A function body that names a credential column, calls a procedure, has an ODBC `{oj …}` or can't be split. */
const opaque = ({ text, mode }: SqlText) =>
  readTokens(text, mode)?.some(
    (token) =>
      credentialColumn(token.lower) ||
      (token.kind === "word" && token.lower === "call") ||
      (token.kind === "symbol" && token.lower === "{")
  ) ?? true;
