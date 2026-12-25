import { SAFE_DEFAULT } from "../catalogDefaults.ts";
import { Predicate } from "effect";
import { catalogReadRefused, postgresQuote as quote, projectCatalog } from "../catalogRead.ts";
import type { Database } from "bun:sqlite";
import { reference } from "../readExpression.ts";
import { identifierText, readProjection, type Tokens } from "../readProjection.ts";
import { closing, flatSelectList, symbol, word } from "../readShape.ts";
import { readTokens, type ReadToken } from "../readTokens.ts";
import { namesCredential } from "../readVisibility.ts";
import { scrubCatalogText } from "../schemaScrub.ts";
import { sqliteSchemaName } from "./guard.ts";
import { SCHEMA_COLUMNS, sqliteCatalogName, sqlitePragmaFacts } from "./catalogFacts.ts";
import type { SqliteValue } from "./jobs.ts";

const SQLITE = { engine: "sqlite" } as const;

const SCHEMA_DEFINITION_BYTES = 1024 * 1024;

const REDACTED = "[redacted]";

const CONSTRAINT = [
  "constraint",
  "primary",
  "not",
  "null",
  "unique",
  "check",
  "references",
  "collate",
  "generated",
  "as",
  "default",
];

const FORMAT = /^(?:%[defFGgHIjJklmMpPRsSTUuVwWY%]|[ :./_+TZ-])*$/;

const literal = (token: ReadToken | undefined, value: string) =>
  token?.kind === "literal" && token.text === value;

function harmlessTime(tokens: Tokens) {
  const fn = tokens[0];

  if (!symbol(tokens[1], "(") || !symbol(tokens.at(-1), ")")) return false;

  if (word(fn, "date", "time", "datetime")) return tokens.length === 4 && literal(tokens[2], "now");

  if (!word(fn, "strftime") || tokens[2]?.kind !== "literal" || !FORMAT.test(tokens[2].text ?? ""))
    return false;

  return (
    tokens.length === 4 ||
    (tokens.length === 6 && symbol(tokens[3], ",") && literal(tokens[4], "now"))
  );
}

function harmlessDefault(tokens: Tokens, start: number) {
  const wrapped = symbol(tokens[start], "(");
  const end = wrapped ? closing(tokens, start) : start;
  const next = tokens[end + 1];

  if (next !== undefined && !word(next, ...CONSTRAINT) && !symbol(next, ")") && !symbol(next, ","))
    return false;
  let value = wrapped ? tokens.slice(start + 1, end) : tokens.slice(start, end + 1);

  while (symbol(value[0], "(") && closing(value, 0) === value.length - 1)
    value = value.slice(1, -1);

  return value.length === 1
    ? word(value[0], ...SAFE_DEFAULT) || literal(value[0], "")
    : wrapped && harmlessTime(value);
}

function generatedItem(sql: string, tokens: Tokens, start: number, end: number) {
  const name = tokens[start];

  if (name?.text === undefined) return undefined;

  for (let i = start + 1; i < end; i++) {
    const token = tokens[i];

    if (word(token, "as") && symbol(tokens[i + 1], "(")) {
      const stop = closing(tokens, i + 1);

      return stop < end
        ? ([name.lower, sql.slice(tokens[i + 1]!.end, tokens[stop]!.start)] as const)
        : undefined;
    }

    if (symbol(token, "(")) i = closing(tokens, i);
  }

  return undefined;
}

/** SQLite lists which columns are generated in table_xinfo, but keeps the expression in the DDL. */
export function generatedSqlite(sql: string | null) {
  const tokens = sql === null ? undefined : readTokens(sql, SQLITE);
  const expressions = new Map<string, string>();

  if (tokens === undefined || sql === null || !word(tokens[0], "create")) return expressions;
  const open = tokens.findIndex((token) => symbol(token, "("));

  if (open < 0) return expressions;
  const end = closing(tokens, open);
  let start = open + 1;

  for (let i = start; i <= end; i++) {
    if (symbol(tokens[i], "(")) i = closing(tokens, i);
    else if (i === end || symbol(tokens[i], ",")) {
      const expression = generatedItem(sql, tokens, start, i);

      if (expression !== undefined) expressions.set(...expression);
      start = i + 1;
    }
  }

  return expressions;
}

function containsComment(tokens: Tokens, sql: string) {
  let end = 0;

  for (const token of tokens) {
    if (/\/\*|--/.test(sql.slice(end, token.start))) return true;
    end = token.end;
  }

  return /\/\*|--/.test(sql.slice(end));
}

function mayBeLiteral(token: ReadToken, sql: string) {
  return (
    token.kind === "literal" ||
    (token.kind === "word" && /^\d/.test(token.lower)) ||
    (token.kind === "name" && sql[token.start] === '"')
  );
}

function displayDefinition(value: SqliteValue) {
  if (value === null) return null;

  if (!Predicate.isString(value)) return REDACTED;
  const tokens = readTokens(value, SQLITE);

  if (tokens === undefined) return REDACTED;

  if (containsComment(tokens, value)) return REDACTED;
  const sensitive = namesCredential(tokens);
  const table = word(tokens[0], "create") && word(tokens[1], "table");
  const numeric = tokens.some((token) => token.kind === "word" && /^\d/.test(token.lower));
  const expression = tokens.some((token) => word(token, "as", "check", "generated"));

  if (numeric && (!table || expression)) return REDACTED;

  const safe = table
    ? tokens.every(
        (token, i) =>
          !word(token, "default") ||
          harmlessDefault(tokens, i + 1) ||
          (!sensitive && tokens[i + 1]?.kind === "literal")
      )
    : !sensitive || !tokens.some((token) => mayBeLiteral(token, value));

  return safe ? scrubCatalogText(value) : REDACTED;
}

function displayDefault(value: SqliteValue) {
  if (value === null) return null;

  if (!Predicate.isString(value) || value.length > SCHEMA_DEFINITION_BYTES) return REDACTED;
  const tokens = readTokens(value, SQLITE);
  const end = tokens && (symbol(tokens[0], "(") ? closing(tokens, 0) : 0);

  return tokens !== undefined &&
    end === tokens.length - 1 &&
    !containsComment(tokens, value) &&
    harmlessDefault(tokens, 0)
    ? scrubCatalogText(value)
    : REDACTED;
}

/** SQLite takes a string as a table's name: in FROM, after a schema, and in `x IN 'table'`. */
const namesRelation = (tokens: Tokens, i: number) =>
  tokens[i]!.clause === "from" || symbol(tokens[i - 1], ".") || word(tokens[i - 1], "in");

export function sqliteCatalogReadSql(db: Database, sql: string) {
  return projectCatalog(sql, SQLITE, {
    quote,
    nested: true,
    watches: (tokens, i) => {
      const token = tokens[i];

      return (
        token !== undefined &&
        token.kind !== "symbol" &&
        (token.kind !== "literal" || namesRelation(tokens, i)) &&
        sqliteCatalogName(token.lower)
      );
    },
    project: (source) => {
      if ("table" in source)
        return sqliteSchemaName(source.table)
          ? schemaDefinitionSelect(
              db,
              source.schema ?? catalogSchema(source.table),
              source.table,
              false
            )
          : undefined;
      const name = source.metadata.toLowerCase();
      const columns = sqlitePragmaFacts(name);

      if (columns === undefined) throw catalogReadRefused();

      const argument = `'${source.argument.replaceAll("'", "''")}'`;
      const scrub = catalogFunction(db, displayDefault);

      const select = columns.map((column) =>
        column === "dflt_value" ? `${scrub}(dflt_value) AS dflt_value` : quote(column)
      );

      return `SELECT ${select.join(", ")} FROM ${quote(name)}(${argument})`;
    },
  });
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function sourceEnd(tokens: Tokens, start: number) {
  let at = start;

  for (; at < tokens.length; at++) {
    if (
      word(tokens[at], "where", "having", "limit") ||
      (word(tokens[at], "order", "group") && word(tokens[at + 1], "by")) ||
      (word(tokens[at], "window") && word(tokens[at + 2], "as"))
    )
      break;

    if (symbol(tokens[at], "(")) at = closing(tokens, at);
  }

  return at;
}

function star(item: Tokens) {
  if (!symbol(item.at(-1), "*")) return false;

  if (item.length === 1) return true;

  return symbol(item.at(-2), ".") && reference(item)?.end === item.length - 2;
}

function plainSql(item: Tokens) {
  const ref = reference(item);

  if (ref?.path.at(-1)?.toLowerCase() !== "sql") return false;

  if (ref.end === item.length) return true;
  const alias = item[ref.end];
  const at = ref.end + Number(word(alias, "as"));

  return (
    at + 1 === item.length &&
    !word(item[at], "isnull", "notnull") &&
    (identifierText(item[at]) !== undefined || item[at]?.kind === "literal")
  );
}

function selectEdits(
  tokens: Tokens,
  items: ReadonlyArray<readonly [number, number]>,
  alias: string
) {
  const columns: boolean[] = [];
  const edits: Edit[] = [];

  for (const [start, end] of items) {
    const item = tokens.slice(start, end);

    if (star(item)) {
      columns.push(...SCHEMA_COLUMNS.map((name) => name === "sql"));
      edits.push({
        start: tokens[start]!.start,
        end: tokens[end - 1]!.end,
        text: SCHEMA_COLUMNS.map((name) => `${alias}.${quote(name)}`).join(", "),
      });
    } else columns.push(plainSql(item));
  }

  return { columns, edits };
}

function stripSchemaQualifiers(tokens: Tokens, edits: Edit[], schema: string, table: string) {
  for (const [i, token] of tokens.entries()) {
    if (
      identifierText(token)?.toLowerCase() !== schema ||
      !symbol(tokens[i + 1], ".") ||
      identifierText(tokens[i + 2])?.toLowerCase() !== table ||
      !symbol(tokens[i + 3], ".")
    )
      continue;

    if (!edits.some(({ start, end }) => start <= token.start && token.start < end))
      edits.push({ start: token.start, end: tokens[i + 1]!.end, text: "" });
  }
}

function rewrite(sql: string, edits: Edit[]) {
  let result = "";
  let at = 0;

  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
    result += sql.slice(at, start) + text;
    at = end;
  }

  return result + sql.slice(at);
}

interface CatalogDatabase extends Database {
  function(
    name: string,
    options: { deterministic: boolean; directOnly: boolean },
    render: (value: SqliteValue) => string | null
  ): void;
}

const acceptsCatalogFunctions = (db: Database): db is CatalogDatabase =>
  "function" in db && Predicate.isFunction(db.function);

function catalogFunction(db: Database, render: (value: SqliteValue) => string | null) {
  if (!acceptsCatalogFunctions(db)) throw catalogReadRefused();
  const scrub = `polaris_ddl_${crypto.randomUUID().replaceAll("-", "")}`;
  db.function(scrub, { deterministic: true, directOnly: true }, render);

  return scrub;
}

const catalogSchema = (table: string) =>
  table.toLowerCase().startsWith("sqlite_temp_") ? "temp" : "main";

function schemaDefinitionSelect(db: Database, schema: string, table: string, rowids = true) {
  const scrub = catalogFunction(db, displayDefinition);
  const identities = rowids ? "rowid AS rowid, oid AS oid, _rowid_ AS _rowid_, " : "";

  return `SELECT type, name, tbl_name, rootpage, ${identities}CASE WHEN length(CAST(sql AS BLOB)) > ${SCHEMA_DEFINITION_BYTES} THEN '${REDACTED}'
      ELSE ${scrub}(sql) END AS sql FROM ${quote(schema)}.${quote(table)}`;
}

/** A direct catalog read evaluates predicates and ordering on scrubbed definitions, never raw DDL. */
export function schemaRead(db: Database, sql: string) {
  const tokens = readTokens(sql, SQLITE);
  const list = tokens && flatSelectList(tokens, SQLITE);
  const from = list?.items.at(-1)?.[1];

  if (
    tokens === undefined ||
    list === undefined ||
    from === undefined ||
    !word(tokens[from], "from")
  )
    return undefined;
  const sources = readProjection(tokens, "sqlite", false)?.arms[0]?.sources;
  const source = sources?.[0];

  if (
    sources?.length !== 1 ||
    source === undefined ||
    !("table" in source) ||
    !sqliteSchemaName(source.table)
  )
    return undefined;

  const schema = source.schema ?? catalogSchema(source.table);

  const alias = quote(source.alias);
  const { columns, edits } = selectEdits(tokens, list.items, alias);
  const start = from + 1;
  const end = sourceEnd(tokens, start);

  edits.push({
    start: tokens[start]!.start,
    end: tokens[end - 1]!.end,
    text: `(${schemaDefinitionSelect(db, schema, source.table)}) AS ${alias}`,
  });
  stripSchemaQualifiers(tokens, edits, schema.toLowerCase(), source.table.toLowerCase());

  return { sql: rewrite(sql, edits), columns };
}
