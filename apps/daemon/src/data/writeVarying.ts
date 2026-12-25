/** What a write computes afresh each time it runs, so its preview can't show it (V-558, ADR 0091). */
import type { TransactionSQL } from "bun";
import { Schema } from "effect";
import { attributeNames, functionCalls, type LexicalMode } from "./guard.ts";
import { names } from "./writeProof.ts";
import { commaList, closing, type Tokens } from "./writeRedaction.ts";
import { explicitInsertColumns } from "./writeRows.ts";
import {
  QUERY,
  identifier,
  sqlTokens,
  topLevel,
  updatedColumns,
  type writePlan,
} from "./writeSql.ts";
import type { WriteTable } from "./writeTable.ts";

const words = (text: string) => new Set(text.toUpperCase().split(" "));

/** The time, by names both engines read without brackets. */
const CLOCK_WORDS = words(
  "current_timestamp current_date current_time localtime localtimestamp utc_date utc_time utc_timestamp"
);

const CLOCK_CALLS = words(
  "now transaction_timestamp statement_timestamp clock_timestamp timeofday sysdate curdate curtime unix_timestamp"
);

/** A fresh id: whatever the value, it is as the statement says. */
const ID_CALLS = words(
  "gen_random_uuid uuidv4 uuidv7 uuid_generate_v1 uuid_generate_v1mc uuid_generate_v4 uuid"
);

/** MySQL has no catalog of these; PostgreSQL's come from pg_proc. */
const MYSQL_VARYING = new Set(
  "rand random_bytes uuid uuid_short found_rows row_count last_insert_id connection_id".split(" ")
);

/** What may surround a clock or an id for the whole value to still be only that. */
const AROUND = words(
  "( ) + - , : at time zone interval microsecond second minute hour day week month quarter year timestamp timestamptz date text uuid varchar pg_catalog . date_add date_sub date_trunc"
);

const STARTS_CONDITION = words("where when on having");

const STARTS_VALUE = words("select then else end set values join union intersect except");

const isClock = (tokens: Tokens, i: number) =>
  CLOCK_WORDS.has(tokens[i]!.word) ||
  (CLOCK_CALLS.has(tokens[i]!.word) && tokens[i + 1]?.word === "(");

const isId = (tokens: Tokens, i: number) =>
  ID_CALLS.has(tokens[i]!.word) && tokens[i + 1]?.word === "(";

/** Whether the value is only a clock, moved by an interval at most, or only a fresh id. */
const generated = (value: Tokens) =>
  value.some((_, i) => isClock(value, i) || isId(value, i)) &&
  value.every(
    (token, i) =>
      isClock(value, i) ||
      isId(value, i) ||
      AROUND.has(token.word) ||
      /^[\d.]+$/.test(token.word) ||
      (token.word === "literal" && token.raw.startsWith("'"))
  );

/**
 * Whether a clock is part of a value, not just of a condition such as `CASE WHEN at < now()`. A
 * bracket's own condition ends with it.
 */
function clockInValue(tokens: Tokens) {
  const outer: Array<boolean> = [];
  let value = true;

  return tokens.some((token, i) => {
    if (token.word === "(") outer.push(value);
    else if (token.word === ")") value = outer.pop() ?? true;
    else if (STARTS_CONDITION.has(token.word)) value = false;
    else if (STARTS_VALUE.has(token.word)) value = true;

    return value && isClock(tokens, i);
  });
}

type Plan = ReturnType<typeof writePlan>;

/** Each value the statement writes, with its column; the whole source of an INSERT … SELECT. */
function writtenValues(plan: Plan, mode: LexicalMode, table: WriteTable) {
  const tokens = sqlTokens(plan.sql, mode);

  if (plan.keyword === "UPDATE") {
    const set = topLevel(tokens).find((token) => token.word === "SET")!;
    const clause = tokens.filter((t) => t.start > set.start && t.start < plan.whereOffset);
    const columns = updatedColumns(plan.sql, mode);

    return commaList(clause).map((assignment, i) => ({
      column: columns[i],
      value: assignment.slice(assignment.findIndex((token) => token.word === "=") + 1),
    }));
  }

  const source = tokens.filter((token) => token.start >= plan.targetEnd);
  const values = source.findIndex((token) => token.word === "VALUES");
  const list = source[0]?.word === "(" ? closing(source, 0) + 1 : 0;

  if (values !== list) return [{ column: undefined, value: source }];
  const columns = explicitInsertColumns(plan, mode, table.columns);
  const rows: Array<{ column: string | undefined; value: Tokens }> = [];

  for (let i = values + 1; i < source.length; i++) {
    if (source[i]!.word !== "(") continue;
    const close = closing(source, i);

    if (close < 0) break;
    rows.push(
      ...commaList(source.slice(i + 1, close)).map((value, at) => ({ column: columns[at], value }))
    );
    i = close;
  }

  return rows;
}

const Names = Schema.Array(Schema.Struct({ name: Schema.String }));

/** The functions the statement calls whose result can change within one transaction. */
async function volatileCalls(tx: TransactionSQL, sql: string, mode: LexicalMode) {
  const called = [
    ...new Set([
      ...functionCalls(sql, mode).map((call) => call.name),
      ...attributeNames(sql, mode),
    ]),
  ];

  if (mode.engine === "mysql") return called.filter((name) => MYSQL_VARYING.has(name));

  if (called.length === 0) return [];

  return Schema.decodeUnknownSync(Names)(
    await tx`SELECT DISTINCT proname::text AS name FROM pg_catalog.pg_proc
      WHERE proname = ANY(${called}::text[]) AND provolatile = 'v'`
  ).map(({ name }) => name);
}

const Computed = Schema.Array(Schema.Struct({ name: Schema.String, expression: Schema.String }));

/**
 * What an UPDATE also sets when it runs: MySQL's `ON UPDATE CURRENT_TIMESTAMP` columns it doesn't
 * name, and columns computed from those or from `byRun`.
 */
async function setByItself(
  tx: TransactionSQL,
  plan: Plan,
  mode: LexicalMode,
  table: WriteTable,
  byRun: ReadonlyArray<string>
): Promise<ReadonlyArray<string>> {
  if (mode.engine === "postgres") {
    if (byRun.length === 0) return [];

    return Schema.decodeUnknownSync(Names)(
      await tx`SELECT DISTINCT g.attname::text AS name FROM pg_catalog.pg_attribute g
        JOIN pg_catalog.pg_attrdef d ON d.adrelid=g.attrelid AND d.adnum=g.attnum
        JOIN pg_catalog.pg_depend p ON p.classid='pg_catalog.pg_attrdef'::regclass AND p.objid=d.oid
          AND p.refclassid='pg_catalog.pg_class'::regclass AND p.refobjid=g.attrelid
        JOIN pg_catalog.pg_attribute b ON b.attrelid=g.attrelid AND b.attnum=p.refobjsubid
        WHERE g.attrelid=to_regclass(${table.sql}) AND g.attgenerated<>'' AND g.attnum<>b.attnum
          AND b.attname = ANY(${[...byRun]}::text[])`
    ).map(({ name }) => name);
  }

  const columns = Schema.decodeUnknownSync(Computed)(
    await tx`SELECT CAST(COLUMN_NAME AS CHAR) AS name,CAST(COALESCE(GENERATION_EXPRESSION,'') AS CHAR) AS expression
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=${table.schema} AND TABLE_NAME=${table.table}
      AND (EXTRA LIKE '%on update current_timestamp%' OR COALESCE(GENERATION_EXPRESSION,'')<>'')
      ORDER BY ORDINAL_POSITION`
  );

  const written = updatedColumns(plan.sql, mode);

  const found = columns
    .filter(({ name, expression }) => expression === "" && !names(written, name, "mysql"))
    .map(({ name }) => name);

  // In order: a computed column may read only the computed columns before it.
  for (const { name, expression } of columns)
    if ([...byRun, ...found].some((column) => reads(expression, column))) found.push(name);

  return found;
}

/** Whether MySQL's stored text of a computed column names `column`. */
const reads = (expression: string, column: string) =>
  expression.toLowerCase().includes(identifier(column, "mysql").toLowerCase());

export interface Varying {
  /** The preview would show a value or rows that the approved run need not repeat. */
  readonly unprovable: boolean;
  /** Columns set when the statement runs: to the time, to a fresh id, or computed from one. */
  readonly generated: ReadonlyArray<string>;
}

/** Reads only literals, parameters and the row's own columns: all a MySQL table without a key may. */
const plain = (sql: string, mode: LexicalMode) =>
  functionCalls(sql, mode).length === 0 &&
  !sqlTokens(sql, mode).some((token) => QUERY.has(token.word) || CLOCK_WORDS.has(token.word));

export async function varying(
  tx: TransactionSQL,
  plan: Plan,
  mode: LexicalMode,
  table: WriteTable | undefined
): Promise<Varying> {
  if (table === undefined) return { unprovable: false, generated: [] };
  const values = plan.keyword === "DELETE" ? [] : writtenValues(plan, mode, table);
  const fixed = values.filter(({ value }) => !generated(value));

  const byRun = values.flatMap(({ column, value }) =>
    column !== undefined && generated(value) ? [column] : []
  );

  // One row's own value would go unchecked where another row's is the time or an id.
  const mixed = fixed.some(
    ({ column }) => column !== undefined && names(byRun, column, mode.engine)
  );

  const calls = await volatileCalls(tx, plan.sql, mode);

  const free = (name: string) =>
    CLOCK_CALLS.has(name.toUpperCase()) || ID_CALLS.has(name.toUpperCase());

  const unprovable =
    mixed ||
    calls.some((name) => !free(name)) ||
    [...fixed.map(({ value }) => value), sqlTokens(plan.where, mode)].some((tokens) =>
      tokens.some((_, i) => isId(tokens, i))
    ) ||
    fixed.some(({ value }) => clockInValue(value)) ||
    (mode.engine === "mysql" &&
      (sqlTokens(plan.sql, mode).some((token) => token.word === "@") ||
        (plan.keyword !== "INSERT" &&
          !table.primaryKey.length &&
          !plain(plan.sql.slice(plan.targetEnd), mode))));

  const more =
    plan.keyword === "UPDATE" && !unprovable ? await setByItself(tx, plan, mode, table, byRun) : [];

  return { unprovable, generated: [...byRun, ...more] };
}
