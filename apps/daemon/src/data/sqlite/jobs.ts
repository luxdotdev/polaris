/** Work done on a read-only SQLite handle inside the query Worker; plain data in and out. */
import { Database } from "bun:sqlite";
import { realpathSync } from "node:fs";
import { Predicate } from "effect";
import { scrubCatalogText } from "../schemaScrub.ts";
import { guardSqliteRead, sqliteSchemaName, sqliteSourceNames, sqliteTokens } from "./guard.ts";

export type SqliteValue = string | number | bigint | boolean | Uint8Array | null;

/** Text and blob cells longer than this many characters or bytes are clipped in the database. */
export const SQLITE_CELL_CAP = 10000;

export interface ReadJob {
  readonly kind: "read";
  readonly file: string;
  readonly sql: string;
  readonly params: ReadonlyArray<SqliteValue>;
  /** Rows to return; one more is read to establish truncation. */
  readonly limit: number;
  /** List the tables and views the statement names, for redaction. */
  readonly relations?: boolean;
}

/** One table or view a read names, with a view's own SQL. */
export interface NamedRelation {
  readonly name: string;
  readonly schema?: string;
  readonly columns: ReadonlyArray<{ readonly name: string; readonly explicitOnly?: boolean }>;
  readonly definition?: string;
  readonly rowid?: boolean;
  readonly rowidKey?: string;
  readonly rowidLabel?: string;
}

export interface CatalogJob {
  readonly kind: "catalog";
  readonly file: string;
  /** One relation, or every table and view when absent. */
  readonly table?: string;
  /** Read indexes and foreign keys as well as columns. */
  readonly detail: boolean;
}

export type SqliteJob = ReadJob | CatalogJob;

export interface ReadOutput {
  readonly columns: ReadonlyArray<{ name: string; type: string }>;
  readonly rows: ReadonlyArray<ReadonlyArray<SqliteValue>>;
  readonly width?: number;
  readonly queryPlan?: boolean;
  readonly schemaDisplay?: boolean;
  /** Original sizes of clipped cells, keyed `row:column`. */
  readonly clipped: ReadonlyArray<readonly [string, number]>;
  readonly truncated: boolean;
  /** Null when relation visibility could not be determined; absent when not requested. */
  readonly relations?: ReadonlyArray<NamedRelation> | null;
}

export interface CatalogRelation {
  readonly name: string;
  readonly view: boolean;
  readonly sql: string | null;
  readonly columns: ReadonlyArray<{
    name: string;
    type: string;
    notnull: boolean;
    default: string | null;
    pk: number;
    hidden: number;
  }>;
  readonly foreignKeys: ReadonlyArray<{ from: string; table: string; to: string | null }>;
  readonly indexes: ReadonlyArray<{
    name: string;
    unique: boolean;
    origin: string;
    columns: string[];
    sql: string | null;
  }>;
}

export interface CatalogOutput {
  readonly relations: ReadonlyArray<CatalogRelation>;
  readonly total: number;
}

/** The database enforces read-only: no write can commit through this handle. */
export function openReadOnly(file: string) {
  // The Daemon resolved this path's links when it chose the file; one swapped in since is refused.
  if (realpathSync(file) !== file)
    throw Object.assign(new Error("The database file moved since Polaris found it."), {
      code: "SQLITE_CANTOPEN",
    });

  const db = new Database(file, { readonly: true, create: false, safeIntegers: true });
  db.exec("PRAGMA trusted_schema = OFF");
  db.exec("PRAGMA busy_timeout = 5000");

  return db;
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Compiles a statement; an error here is about its text, never about a row (V-525). */
function compile<A>(prepare: () => A): A {
  try {
    return prepare();
  } catch (error) {
    throw error instanceof Error ? Object.assign(error, { beforeRows: true }) : error;
  }
}

export function runRead(db: Database, job: ReadJob): ReadOutput {
  const checked = guardSqliteRead(job.sql);
  const statement = compile(() => db.prepare(checked.sql));

  // sqlite3_stmt_readonly; older bun-types lack the property Bun 1.4.4 has.
  if ("readonly" in statement && statement.readonly === false)
    throw Object.assign(new Error("This statement writes to the database."), {
      code: "SQLITE_READONLY",
    });

  const names = statement.columnNames.slice(0, 256);
  const declared = statement.declaredTypes;
  const params = [...job.params];

  if (checked.keyword === "EXPLAIN") {
    const rows = statement.values(...params).slice(0, job.limit + 1);

    const tokens = sqliteTokens(checked.sql);
    const output = finish(names, declared, rows, [], job.limit, statement.columnNames.length);

    if (job.relations === true && tokens[1]?.word === "QUERY" && tokens[2]?.word === "PLAN")
      return { ...output, queryPlan: true };

    return withRelations(db, job, output);
  }

  const { rows, clipped, over } = budgetedRows(db, checked.sql, params, job.limit);

  const result = finish(names, declared, rows, clipped, job.limit, statement.columnNames.length);
  const output = withRelations(db, job, result);

  const display = job.relations === true ? schemaDisplay(checked.sql, output) : output;

  return over ? { ...display, truncated: true } : display;
}

const SCHEMA_COLUMNS = ["type", "name", "tbl_name", "rootpage", "sql"];

/** Plain catalog reads get display-safe definitions; expressions and nested reads stay masked. */
const DIRECT_SCHEMA =
  /^\s*select\s+(\*|(?:type|name|tbl_name|rootpage|sql)(?:\s*,\s*(?:type|name|tbl_name|rootpage|sql))*)\s+from\s+(?:main\s*\.\s*)?(?:sqlite_schema|sqlite_master|sqlite_temp_schema|sqlite_temp_master)(?:\s+where\s+name\s*=\s*(?:\?|(?:'(?:''|[^'])*')))?\s*$/i;

function schemaDisplay(sql: string, output: ReadOutput): ReadOutput {
  const select = sql.match(DIRECT_SCHEMA)?.[1];

  if (select === undefined) return output;
  const names = select === "*" ? SCHEMA_COLUMNS : select.toLowerCase().split(/\s*,\s*/);

  if (
    output.width !== names.length ||
    names.some((name, i) => name !== output.columns[i]?.name.toLowerCase())
  )
    return output;
  const clipped = new Set(output.clipped.map(([key]) => key));

  const rows = output.rows.map((row, i) =>
    row.map((value, j) =>
      names[j] === "sql" ? schemaDefinition(value, clipped.has(`${i}:${j}`)) : value
    )
  );

  return { ...output, rows, schemaDisplay: true };
}

function schemaDefinition(value: SqliteValue, clipped: boolean): SqliteValue {
  if (value === null) return null;

  if (!Predicate.isString(value) || clipped || !/^CREATE TABLE\b/i.test(value)) return "[redacted]";

  // Defaults can be strings, numbers, blobs or expressions, so don't show any part of them.
  try {
    if (sqliteTokens(value).some((token) => token.word === "DEFAULT") || /\/\*|--/.test(value))
      return "[redacted]";

    return scrubCatalogText(value);
  } catch {
    return "[redacted]";
  }
}

function withRelations(db: Database, job: ReadJob, output: ReadOutput): ReadOutput {
  if (job.relations !== true) return output;

  try {
    return { ...output, relations: namedRelations(db, job.sql) };
  } catch {
    return { ...output, relations: null };
  }
}

function schemaRelation(candidate: string): NamedRelation | undefined {
  if (!sqliteSchemaName(candidate)) return undefined;
  const name = candidate.toLowerCase();

  return {
    name,
    schema: name.startsWith("sqlite_temp_") ? "temp" : "main",
    columns: SCHEMA_COLUMNS.map((name) => ({ name })),
  };
}

/** Possible source tables and views, including those the view definitions read. */
function namedRelations(db: Database, sql: string): ReadonlyArray<NamedRelation> | null {
  const find = db.query(
    `SELECT name, sql, type, EXISTS(SELECT 1 FROM pragma_table_list() t
      WHERE t.schema='main' AND t.name=sqlite_schema.name AND t.type='table' AND t.wr=0) AS has_rowid
    FROM sqlite_schema WHERE type IN ('table','view') AND name=? COLLATE NOCASE`
  );

  const found = new Map<string, NamedRelation>();
  const candidates = [...sqliteSourceNames(sql)];

  for (const candidate of candidates) {
    const schema = schemaRelation(candidate);

    if (schema !== undefined) {
      found.set(schema.name, schema);
      continue;
    }

    const [row] = find.values(candidate);
    const name = text(row?.[0]);

    if (name === null || found.has(name)) continue;
    const definition = row?.[2] === "view" ? text(row[1]) : null;

    const relation = namedRelation(db, name, definition, Boolean(row?.[3]));

    if (relation === null) return null;
    found.set(name, relation);

    if (definition !== null)
      for (const dependency of sqliteSourceNames(definition)) candidates.push(dependency);
  }

  return [...found.values()];
}

function namedRelation(
  db: Database,
  name: string,
  definition: string | null,
  rowid: boolean
): NamedRelation | null {
  const listed = db
    .query("SELECT name, hidden, type, pk FROM pragma_table_xinfo(?) ORDER BY cid")
    .values(name);

  const columns = listed.map(([column, hidden]) => ({
    name: String(column),
    explicitOnly: hidden === 1,
  }));

  if (columns.length === 0) return null;

  const integerKey = listed.find(
    ([, , type, pk]) => String(type).toLowerCase() === "integer" && Number(pk) === 1
  );

  const indexed =
    rowid && integerKey !== undefined
      ? db.query("SELECT 1 FROM pragma_index_list(?) WHERE origin='pk'").get(name)
      : null;

  const rowidKey = text(integerKey?.[0]);

  const relation: NamedRelation = {
    name,
    columns,
    rowid,
    ...(definition === null ? undefined : { definition }),
  };

  return rowidKey === null
    ? relation
    : { ...relation, rowidKey, rowidLabel: indexed === null ? rowidKey : "rowid" };
}

/** Bytes of cells one read returns at most, as the server engines' `READ_BYTES`. */
export const SQLITE_READ_BYTES = 1024 * 1024;

const cellBytes = (value: SqliteValue) => {
  if (Predicate.isString(value)) return value.length * 3 + 32;

  return value instanceof Uint8Array ? value.byteLength * 2 + 32 : 32;
};

/**
 * Rows read one at a time, each cell clipped in SQL (wider rows clip sooner), stopping once the
 * cells pass `SQLITE_READ_BYTES` so a wide or long result never fills the Daemon's memory.
 */
function budgetedRows(db: Database, sql: string, params: SqliteValue[], limit: number) {
  const inner = db.prepare(`SELECT * FROM (\n${sql}\n)`).columnNames.slice(0, 256);
  const cap = Math.min(SQLITE_CELL_CAP, Math.floor(131072 / Math.max(inner.length, 1)));

  const projection = inner.flatMap((name, i) => {
    const column = quote(name);
    const long = `typeof(${column}) IN ('text','blob') AND length(${column}) > ${cap}`;

    return [
      `CASE WHEN ${long} THEN substr(${column},1,${cap}) ELSE ${column} END AS v${i}`,
      `CASE WHEN ${long} THEN length(CAST(${column} AS BLOB)) END AS n${i}`,
    ];
  });

  const statement = db.prepare<Record<string, SqliteValue>, SqliteValue[]>(
    `SELECT ${projection.join(",") || "NULL"} FROM (\n${sql}\n) LIMIT ${limit + 1}`
  );

  const rows: SqliteValue[][] = [];
  const clipped: Array<readonly [string, number]> = [];
  let bytes = 0;

  for (const record of statement.iterate(...params)) {
    const row = inner.map((_, c) => record[`v${c}`] ?? null);
    bytes += row.reduce<number>((sum, value) => sum + cellBytes(value), 0);

    if (bytes > SQLITE_READ_BYTES && rows.length > 0) return { rows, clipped, over: true };

    inner.forEach((_, c) => {
      const size = record[`n${c}`];

      if (size !== null && size !== undefined) clipped.push([`${rows.length}:${c}`, Number(size)]);
    });
    rows.push(row);
  }

  return { rows, clipped, over: false };
}

function finish(
  names: ReadonlyArray<string>,
  declared: ReadonlyArray<string | null>,
  rows: ReadonlyArray<ReadonlyArray<SqliteValue>>,
  clipped: ReadonlyArray<readonly [string, number]>,
  limit: number,
  width: number
): ReadOutput {
  return {
    columns: names.map((name, i) => ({ name, type: (declared[i] ?? "").toLowerCase() })),
    rows: rows.slice(0, limit).map((row) => row.slice(0, 256)),
    clipped,
    width,
    truncated: rows.length > limit || width > 256,
  };
}

const text = (value: SqliteValue | undefined) =>
  value === null || value === undefined ? null : String(value);

export function runCatalog(db: Database, job: CatalogJob): CatalogOutput {
  const filter = "type IN ('table','view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'";

  const total = Number(
    db.query(`SELECT count(*) FROM sqlite_schema WHERE ${filter}`).values()[0]![0]
  );

  const table = job.table === undefined ? undefined : relationName(db, job.table, filter);

  if (job.table !== undefined && table === undefined) return { relations: [], total };

  const objects = db
    .query(
      `SELECT name,type,sql FROM sqlite_schema WHERE ${filter}${table === undefined ? "" : " AND name=?"} ORDER BY name LIMIT 500`
    )
    .values(...(table === undefined ? [] : [table]));

  return {
    total,
    relations: objects.map(([name, type, sql]) =>
      relation(db, String(name), type === "view", text(sql), job.detail)
    ),
  };
}

/** One identifier: `"quoted"` (`""` is a quote) or bare; returns it and what follows. */
const identifier = (text: string): [string, string] | undefined => {
  if (!text.startsWith('"')) {
    const dot = text.indexOf(".");

    return dot === -1 ? [text, ""] : [text.slice(0, dot), text.slice(dot)];
  }

  const match = /^"((?:[^"]|"")*)"/.exec(text);

  return match ? [match[1]!.replaceAll('""', '"'), text.slice(match[0].length)] : undefined;
};

/** `name`, `"name"`, `main.name` or `"main"."name"` as the relation's name; undefined otherwise. */
const parsedName = (table: string) => {
  const first = identifier(table);

  if (first === undefined || first[0] === "") return undefined;

  if (first[1] === "") return first[0];

  if (!first[1].startsWith(".") || first[0].toLowerCase() !== "main") return undefined;
  const second = identifier(first[1].slice(1));

  return second === undefined || second[1] !== "" || second[0] === "" ? undefined : second[0];
};

/** An exact name first (SQLite allows dots and quotes inside names), then as an identifier. */
function relationName(db: Database, table: string, filter: string) {
  const find = (name: string) =>
    db.query(`SELECT name FROM sqlite_schema WHERE ${filter} AND name=?`).values(name)[0]?.[0];

  const exact = find(table);

  if (exact !== undefined) return String(exact);
  const name = parsedName(table);
  const parsed = name === undefined || name === table ? undefined : find(name);

  return parsed === undefined ? undefined : String(parsed);
}

function relation(
  db: Database,
  name: string,
  view: boolean,
  sql: string | null,
  detail: boolean
): CatalogRelation {
  const columns = db
    .query(`SELECT name,type,"notnull",dflt_value,pk,hidden FROM pragma_table_xinfo(?) LIMIT 257`)
    .values(name)
    .map(([column, type, notnull, value, pk, hidden]) => ({
      name: String(column),
      type: String(type ?? ""),
      notnull: Number(notnull) === 1,
      default: text(value),
      pk: Number(pk),
      hidden: Number(hidden),
    }));

  if (!detail) return { name, view, sql, columns, foreignKeys: [], indexes: [] };

  const foreignKeys = db
    .query(`SELECT "from","table","to" FROM pragma_foreign_key_list(?) ORDER BY id,seq`)
    .values(name)
    .map(([from, target, to]) => ({ from: String(from), table: String(target), to: text(to) }));

  const indexes = db
    .query(`SELECT name,"unique",origin FROM pragma_index_list(?) ORDER BY name LIMIT 257`)
    .values(name)
    .map(([index, unique, origin]) => ({
      name: String(index),
      unique: Number(unique) === 1,
      origin: String(origin),
      columns: db
        .query(`SELECT name FROM pragma_index_xinfo(?) WHERE key=1 ORDER BY seqno`)
        .values(String(index))
        .map(([column]) => (column === null ? "<expression>" : String(column))),
      sql: text(
        db
          .query("SELECT sql FROM sqlite_schema WHERE type='index' AND name=?")
          .values(String(index))[0]?.[0]
      ),
    }));

  return { name, view, sql, columns, foreignKeys, indexes };
}

export function runJob(job: SqliteJob): ReadOutput | CatalogOutput {
  const db = openReadOnly(job.file);

  try {
    return job.kind === "read" ? runRead(db, job) : runCatalog(db, job);
  } finally {
    db.close(false);
  }
}
