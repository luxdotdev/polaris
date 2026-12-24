import { Predicate } from "effect";
import type { Database } from "bun:sqlite";
import { reference } from "../readExpression.ts";
import { identifierText, readProjection, type Tokens } from "../readProjection.ts";
import { closing, flatSelectList, symbol, word } from "../readShape.ts";
import { readTokens, type ReadToken } from "../readTokens.ts";
import { namesCredential } from "../readVisibility.ts";
import { scrubCatalogText } from "../schemaScrub.ts";
import { sqliteSchemaName } from "./guard.ts";
import type { SqliteValue } from "./jobs.ts";

const SQLITE = { engine: "sqlite" } as const;

export const SCHEMA_COLUMNS = ["type", "name", "tbl_name", "rootpage", "sql"];

const SCHEMA_DEFINITION_BYTES = 1024 * 1024;

const REDACTED = "[redacted]";

const SAFE_DEFAULT = [
  "null",
  "true",
  "false",
  "0",
  "1",
  "current_timestamp",
  "current_date",
  "current_time",
];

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

  if (!namesCredential(tokens)) return scrubCatalogText(value);

  if (containsComment(tokens, value)) return REDACTED;
  const table = word(tokens[0], "create") && word(tokens[1], "table");

  const safe = table
    ? tokens.every((token, i) => !word(token, "default") || harmlessDefault(tokens, i + 1))
    : !tokens.some((token) => mayBeLiteral(token, value));

  return safe ? scrubCatalogText(value) : REDACTED;
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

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

function displaySource(db: Database, schema: string, table: string, alias: string) {
  if (!acceptsCatalogFunctions(db)) throw new Error("SQLite catalog display is unavailable");
  const scrub = `polaris_ddl_${crypto.randomUUID().replaceAll("-", "")}`;
  db.function(scrub, { deterministic: true, directOnly: true }, displayDefinition);

  return `(SELECT type, name, tbl_name, rootpage, rowid AS rowid, oid AS oid, _rowid_ AS _rowid_,
    CASE WHEN length(CAST(sql AS BLOB)) > ${SCHEMA_DEFINITION_BYTES} THEN '${REDACTED}'
      ELSE ${scrub}(sql) END AS sql FROM ${quote(schema)}.${quote(table)}) AS ${alias}`;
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

  const schema =
    source.schema ?? (source.table.toLowerCase().startsWith("sqlite_temp_") ? "temp" : "main");

  const alias = quote(source.alias);
  const { columns, edits } = selectEdits(tokens, list.items, alias);
  const start = from + 1;
  const end = sourceEnd(tokens, start);

  edits.push({
    start: tokens[start]!.start,
    end: tokens[end - 1]!.end,
    text: displaySource(db, schema, source.table, alias),
  });
  stripSchemaQualifiers(tokens, edits, schema.toLowerCase(), source.table.toLowerCase());

  return { sql: rewrite(sql, edits), columns };
}
