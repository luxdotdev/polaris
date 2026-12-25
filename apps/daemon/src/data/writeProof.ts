/** Ties a write to the rows and values its preview showed, or says it can't (V-558, ADR 0091). */
import type { TransactionSQL } from "bun";
import type { DataValue } from "@polaris/protocol";
import { Schema } from "effect";
import { bindValues, cursorRead, knownCredentials, mysqlRead, type Active } from "./execution.ts";
import { serverEngine } from "./engine.ts";
import type { LexicalMode } from "./guard.ts";
import { decodeResult, mysqlValue, type Column, type RawResult } from "./values.ts";
import type { WriteInput } from "./writeExecution.ts";
import { credentialColumn } from "./writeRedaction.ts";
import {
  MAX_IDENTITIES,
  explicitInsertColumns,
  identityHash,
  identityRows,
  insertedRows,
  rawIdentity,
} from "./writeRows.ts";
import { identifier, sqlTokens, writeError, type writePlan } from "./writeSql.ts";
import type { WriteTable } from "./writeTable.ts";

export type Param = ReturnType<typeof bindValues>[number] | Uint8Array;

export type PreviewRaw = RawResult & {
  truncated?: boolean;
  clipped?: ReadonlyMap<string, { preview: string; bytes: number }>;
};

export interface ShownRows {
  readonly columns: ReadonlyArray<Column>;
  readonly rows: DataValue[][];
  readonly raw?: PreviewRaw | undefined;
}

/** The rows a WHERE picked, locked, with what later tells them apart. */
export interface LockedRows {
  readonly identity: string;
  readonly count: number;
  /** A digest of each row's key and the values the write changes or deletes. */
  readonly digests: ReadonlyArray<string>;
  /** Matches only these rows; undefined for a MySQL table without a primary key. */
  readonly fence: ((params: number) => Fence) | undefined;
}

interface Fence {
  readonly sql: string;
  readonly params: ReadonlyArray<Param>;
}

/** Each identity's key, place and digest: more than a read's own bound, still a few megabytes. */
const LOCKED_BYTES = 8 * 1024 * 1024;

/** The most parameters MySQL's protocol takes in one statement. */
const MYSQL_PARAMS = 65_535;

const ROW = "polaris_row";

const SHOWN_ROWS = 20;

const sha256 = (texts: ReadonlyArray<string>) =>
  Bun.CryptoHasher.hash("sha256", [...texts].sort().join("\n"), "hex");

/** Whether `list` names `column` as its engine compares column names. */
export const names = (
  list: ReadonlyArray<string>,
  column: string,
  engine: WriteInput["source"]["engine"]
) =>
  list.some((name) =>
    engine === "mysql" ? name.toLowerCase() === column.toLowerCase() : name === column
  );

/** A SQL digest of a row's `columns`, or of the whole row. */
function rowDigest(table: WriteTable, columns: ReadonlyArray<string> | undefined, pg: boolean) {
  const quoted = (columns ?? table.columns).map((name) =>
    identifier(name, pg ? "postgres" : "mysql")
  );

  if (pg) {
    const row =
      columns === undefined
        ? `(${identifier(table.table, "postgres")}.*)`
        : `ROW(${quoted.join(",")})`;

    return `pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(${row}::text,pg_catalog.getdatabaseencoding())),'hex')`;
  }

  const cells = quoted.map((name) => `IFNULL(SHA2(CAST(${name} AS BINARY),256),'null')`);

  return `SHA2(CONCAT_WS(',',${cells.join(",")}),256)`;
}

/** A key's value as read, bound so the server compares it with its own column exactly. */
function keyParam(value: Uint8Array | null | undefined, column: Column, input: WriteInput): Param {
  if (value == null) throw writeError("A primary key could not be read.");
  const buffer = Buffer.from(value);

  if (input.source.engine === "postgres") return buffer.toString();

  // A binary string stays bytes; text goes as text, so the server converts it to the column's own.
  if ([249, 250, 251, 252, 253, 254].includes(column.type))
    return ((column.flags ?? 0) & 128) === 0 ? buffer.toString() : buffer;

  if (column.type === 16 || column.type === 245) return buffer;

  return bindValues([mysqlValue(buffer, column, false)], "mysql")[0]!;
}

/** MySQL compares a decimal column with a string as floats, unless the string is cast. */
const keyPlaceholder = (column: Column) =>
  column.type === 0 || column.type === 246 ? "CAST(? AS DECIMAL(65,30))" : "?";

/** PostgreSQL's place of each row: locked, it can't move before the write. */
const placeFence =
  (places: ReadonlyArray<string>) =>
  (params: number): Fence => {
    const list = (items: ReadonlyArray<string>) =>
      `{${items.map((item) => `"${item}"`).join(",")}}`;

    // A join: the server compares each row with a long `= ANY` list one item at a time.
    return {
      sql: `(tableoid,ctid) IN (SELECT polaris_part::oid,polaris_place::tid FROM unnest($${params + 1}::text::text[],$${params + 2}::text::text[]) AS polaris_rows(polaris_part,polaris_place))`,
      params: [
        list(places.map((place) => place.slice(0, place.indexOf(" ")))),
        list(places.map((place) => place.slice(place.indexOf(" ") + 1))),
      ],
    };
  };

const keyFence =
  (raw: RawResult, table: WriteTable, input: WriteInput) =>
  (params: number): Fence => {
    if (raw.length === 0) return { sql: "FALSE", params: [] };
    const keys = table.primaryKey.map((key) => identifier(key, "mysql"));
    const columns = raw.columns.slice(0, keys.length);

    if (raw.length * keys.length + params > MYSQL_PARAMS)
      throw writeError(
        "This write changes too many rows to check by key.",
        "Narrow the write, or split it."
      );
    const row = `(${columns.map(keyPlaceholder).join(",")})`;

    return {
      sql: `(${keys.join(",")}) IN (${raw.map(() => row).join(",")})`,
      params: raw.flatMap((cells) => columns.map((column, i) => keyParam(cells[i], column, input))),
    };
  };

const readAll = (
  tx: TransactionSQL,
  active: Active,
  input: WriteInput,
  sql: string,
  params: Array<Param>
) =>
  input.source.engine === "postgres"
    ? cursorRead(tx, active, sql, params, MAX_IDENTITIES + 1, { bytes: LOCKED_BYTES })
    : mysqlRead(tx, active, sql, params, MAX_IDENTITIES + 1, { bytes: LOCKED_BYTES });

const cellText = (value: Uint8Array | null | undefined) => Buffer.from(value ?? []).toString();

/** Locks the rows the statement's WHERE picks. `columns` are the ones it writes; none for a DELETE. */
export async function lockRows(
  tx: TransactionSQL,
  active: Active,
  input: WriteInput,
  table: WriteTable,
  where: { sql: string; params: ReadonlyArray<DataValue> },
  columns: ReadonlyArray<string> | undefined
): Promise<LockedRows> {
  const pg = input.source.engine === "postgres";
  const keys = table.primaryKey.map((key) => identifier(key, input.source.engine));
  const digest = rowDigest(table, columns && [...table.primaryKey, ...columns], pg);
  const mark = pg ? `tableoid::text||' '||ctid::text||' '||${digest}` : digest;

  const raw = await readAll(
    tx,
    active,
    input,
    `SELECT ${keys.length ? keys.join(",") : "*"},${mark} AS ${ROW} FROM ${table.sql} ${where.sql}\nLIMIT ${MAX_IDENTITIES + 1} FOR UPDATE`,
    bindValues(where.params, input.source.engine)
  );

  if (raw.truncated || raw.length > MAX_IDENTITIES)
    throw writeError(
      "The complete row identity exceeds the write preview limit.",
      "Narrow the write to at most 10,000 rows with complete keys or row images."
    );
  const last = raw.columns.length - 1;
  const marks = raw.map((row) => cellText(row[last]));
  const places = marks.map((text) => text.slice(0, text.lastIndexOf(" ")));

  return {
    identity: identityHash(
      raw,
      Array.from({ length: last }, (_, i) => i)
    ),
    count: raw.length,
    digests: marks.map((text) => text.slice(text.lastIndexOf(" ") + 1)),
    fence: pg ? placeFence(places) : keys.length ? keyFence(raw, table, input) : undefined,
  };
}

/** `sql` so that it reaches no row outside the fence, whatever its WHERE says when it runs. */
export function fenced(sql: string, where: string, fence: Fence) {
  if (where === "") return `${sql}\nWHERE ${fence.sql}`;
  const at = sql.length - where.length;

  return `${sql.slice(0, at)}WHERE (${where.slice("WHERE".length)}\n) AND ${fence.sql}`;
}

/** The digests PostgreSQL's own write returns: the row as it left it, or as it deleted it. */
export const returning = (table: WriteTable, columns: ReadonlyArray<string> | undefined) =>
  `\nRETURNING ${rowDigest(table, columns && [...table.primaryKey, ...columns], true)} AS ${ROW}`;

const Returned = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ [ROW]: Schema.String })));

/** Each written row's digest after the write; undefined when a row can't be found again. */
export async function writtenDigests(
  tx: TransactionSQL,
  active: Active,
  input: WriteInput,
  table: WriteTable,
  locked: LockedRows,
  columns: ReadonlyArray<string> | undefined,
  result: ReadonlyArray<unknown>
) {
  if (input.source.engine === "postgres") return Returned([...result]).map((row) => row[ROW]);
  const fence = locked.fence?.(0);

  if (columns === undefined || fence === undefined) return [];

  const raw = await readAll(
    tx,
    active,
    input,
    `SELECT ${rowDigest(table, [...table.primaryKey, ...columns], false)} AS ${ROW} FROM ${table.sql} WHERE ${fence.sql}`,
    [...fence.params]
  );

  return raw.length === locked.count ? raw.map((row) => cellText(row[0])) : undefined;
}

/** Whether the write reached exactly the locked rows, and a digest of what it did to them. */
export function changesOf(
  locked: LockedRows,
  affected: number,
  after: ReadonlyArray<string> | undefined,
  deleted: boolean
) {
  if (affected !== locked.count || after === undefined) return undefined;
  const before = sha256(locked.digests);

  // PostgreSQL returns each deleted row: it must be one the preview read.
  if (deleted && after.length > 0 && sha256(after) !== before) return undefined;

  return sha256([`before ${before}`, `after ${sha256(after)}`]);
}

async function rawRead(
  tx: TransactionSQL,
  active: Active,
  sql: string,
  params: Array<ReturnType<typeof bindValues>[number] | Uint8Array>,
  input: WriteInput
) {
  let raw: PreviewRaw;

  if (input.source.engine === "postgres") raw = await cursorRead(tx, active, sql, params, 20);
  else raw = await mysqlRead(tx, active, sql, params, 20);

  for (const key of raw.clipped?.keys() ?? []) {
    const column = Number(key.split(":")[1]);

    if (credentialColumn(raw.columns[column]?.name ?? ""))
      throw writeError(
        "A credential column was clipped before its change could be compared.",
        "Narrow the preview or use your project's migration tool."
      );
  }

  return {
    ...decodeResult(raw, serverEngine(input.source.engine), knownCredentials(input.connection)),
    raw,
  };
}

export function whereParams(
  plan: ReturnType<typeof writePlan>,
  mode: LexicalMode,
  params: ReadonlyArray<DataValue>
) {
  if (mode.engine === "mysql") {
    const preceding = sqlTokens(plan.sql.slice(0, plan.whereOffset), mode).filter(
      (t) => t.word === "?"
    ).length;

    return { sql: plan.where, params: params.slice(preceding) };
  }

  const selected: DataValue[] = [];
  let sql = "";
  let end = 0;

  for (const token of sqlTokens(plan.where, mode)) {
    // PostgreSQL positional parameters are punctuation '$' followed by integer tokens.
    if (token.raw !== "$") continue;
    const match = plan.where.slice(token.start).match(/^\$(\d+)/);

    if (!match) continue;
    selected.push(params[Number(match[1]) - 1] ?? null);
    sql += plan.where.slice(end, token.start) + `$${selected.length}`;
    end = token.start + match[0].length;
  }

  return { sql: sql + plan.where.slice(end), params: selected };
}

/** The first rows of the locked set, as the card shows them; undefined when one can't be read again. */
export async function shownRows(
  tx: TransactionSQL,
  active: Active,
  input: WriteInput,
  table: WriteTable,
  locked: LockedRows
): Promise<ShownRows | undefined> {
  const fence = locked.fence?.(0);

  if (!table.primaryKey.length || fence === undefined) return { columns: [], rows: [] };

  const shown = await rawRead(
    tx,
    active,
    `SELECT * FROM ${table.sql} WHERE ${fence.sql} ORDER BY ${table.primaryKey.map((key) => identifier(key, input.source.engine)).join(",")} LIMIT ${SHOWN_ROWS} FOR UPDATE`,
    [...fence.params],
    input
  );

  return shown.rows.length === Math.min(SHOWN_ROWS, locked.count) ? shown : undefined;
}

export async function afterRows(
  tx: TransactionSQL,
  active: Active,
  input: WriteInput,
  table: WriteTable,
  before: ShownRows
) {
  const rows: DataValue[][] = [];
  let truncated = false;
  const changes: boolean[][] = [];

  const indexes = table.primaryKey.map((key) =>
    before.columns.findIndex((column) => column.name === key)
  );

  const keys = indexes.map((index) => before.columns[index]!);

  for (const row of before.raw ?? []) {
    const params = indexes.map((index, i) => keyParam(row[index], keys[i]!, input));

    const predicate = table.primaryKey
      .map(
        (key, i) =>
          `${identifier(key, input.source.engine)}=${input.source.engine === "postgres" ? `$${i + 1}` : keyPlaceholder(keys[i]!)}`
      )
      .join(" AND ");

    const result = await rawRead(
      tx,
      active,
      `SELECT * FROM ${table.sql} WHERE ${predicate} LIMIT 2`,
      params,
      input
    );

    if (result.rows.length !== 1)
      throw writeError(
        "An updated row could not be read by its original primary key.",
        "Change primary keys through a migration or the app's own code, not execute."
      );
    changes.push(
      result.raw.columns.map((_, i) => rawIdentity(row, [i]) !== rawIdentity(result.raw[0]!, [i]))
    );
    rows.push(...result.rows);
    truncated ||= result.raw.truncated === true;
  }

  return { rows, truncated, changes };
}

export function checkPreviewKeys(raw: PreviewRaw | undefined, primaryKey: ReadonlyArray<string>) {
  if (!raw) return;

  for (const key of primaryKey) {
    const column = raw.columns.findIndex((value) => value.name === key);

    if (
      column < 0 ||
      raw.some((row, index) => row[column] == null || raw.clipped?.has(`${index}:${column}`))
    )
      throw writeError(
        "A primary key was omitted or clipped in the preview.",
        "Use your project's migration tool for this write."
      );
  }
}

export async function insertEvidence(
  tx: TransactionSQL,
  active: Active,
  input: WriteInput,
  table: WriteTable,
  plan: ReturnType<typeof writePlan>,
  mode: LexicalMode,
  identities: RawResult,
  affected: number,
  generated: ReadonlyArray<string>
) {
  const raw = insertedRows(
    identities,
    await identityRows(tx, active, input, table, { sql: "", params: [] }, true),
    table
  );

  if (raw.length !== affected)
    throw writeError(
      "The inserted rows changed during the write. The transaction was rolled back."
    );

  const explicit = explicitInsertColumns(
    plan,
    mode,
    raw.columns.map((c) => c.name)
  );

  const { engine } = input.source;

  const indexes = raw.columns.flatMap((col, i) =>
    names(explicit, col.name, engine) && !names(generated, col.name, engine) ? [i] : []
  );

  const databaseFilledColumns = raw.columns
    .filter((_, i) => !indexes.includes(i))
    .map((column) => column.name);

  const sequenceRows: unknown =
    input.source.engine === "postgres"
      ? await tx`SELECT a.attname::text AS name FROM pg_attribute a WHERE a.attrelid=to_regclass(${table.sql}) AND a.attnum>0 AND NOT a.attisdropped AND pg_get_serial_sequence(${table.sql},a.attname) IS NOT NULL`
      : await tx`SELECT CAST(COLUMN_NAME AS CHAR) AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=${table.schema} AND TABLE_NAME=${table.table} AND EXTRA LIKE '%auto_increment%'`;

  const sequences = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })))(
    sequenceRows
  ).some((column) => databaseFilledColumns.includes(column.name));

  return { raw, identity: identityHash(raw, indexes), databaseFilledColumns, sequences };
}
