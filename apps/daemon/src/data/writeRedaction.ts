/** Credential bindings are scrubbed before the approval is persisted, using the server's lexical mode. */
import { DataValueTags, scrubCredentials, scrubDataValue, type DataValue } from "@polaris/protocol";
import { Match, Option, Predicate, Schema, type Redacted } from "effect";
import { credentialName, credentialStoreName } from "../secrets/credentialNames.ts";
import { liveRedaction } from "../secrets/liveRedaction.ts";
import { scrubCellText } from "./cellText.ts";
import type { LexicalMode } from "./guard.ts";
import { maskJsonCredentials } from "./jsonCredentials.ts";
import { readTokens, type ReadMode } from "./readTokens.ts";
import { sqlTokens, topLevel, type writePlan } from "./writeSql.ts";

const credentialWord =
  /password|passwd|passphrase|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|credential/i;

/** Substring matches keep writes fail-closed for names like `usertoken`; key parts add `pwd`, `pin`, `otp`. */
export const credentialColumn = (name: string) => credentialWord.test(name) || credentialName(name);

/**
 * A table, or its schema, named like a credential store (`api_tokens`, `secrets.items`,
 * `vault.kv`, `user_auth`): every value written to it is hidden.
 */
export const credentialTable = (target: { readonly schema?: string; readonly table: string }) =>
  [target.schema, target.table].some(
    (name) => name !== undefined && (credentialWord.test(name) || credentialStoreName(name))
  );

type Known = ReadonlyArray<Redacted.Redacted<string>>;

/** SQL, a reason or an error for the Query Log or an approval: known credentials and live secrets hidden. */
export const scrubLogText = (text: string, known: Known = []): string => {
  const scrubbed = scrubCredentials(text, known);

  return liveRedaction()?.text(scrubbed) ?? scrubbed;
};

/** `value` with every live Secret Request value in its text replaced. */
const liveDataValue = (value: DataValue): DataValue => {
  const live = liveRedaction();

  if (live === null || value === null || Predicate.isBoolean(value)) return value;

  if (Predicate.isString(value)) return live.text(value);

  if (Predicate.isNumber(value)) {
    const safe = live.text(String(value));

    return safe === String(value) ? value : safe;
  }

  return Match.value(value).pipe(
    Match.tag("Bytes", (v) => {
      const text = v.base64 === undefined ? "" : Buffer.from(v.base64, "base64").toString("utf8");

      return DataValueTags.cases.Bytes.make({
        length: v.length,
        ...(v.base64 === undefined || live.text(text) !== text ? undefined : { base64: v.base64 }),
        ...(v.preview === undefined ? undefined : { preview: live.text(v.preview) }),
      });
    }),
    Match.tag("BigInt", "Numeric", (v) => ({ ...v, value: live.text(v.value) })),
    Match.tag("Json", (v) => DataValueTags.cases.Json.make({ text: live.text(v.text) })),
    Match.tag("Timestamp", (v) => DataValueTags.cases.Timestamp.make({ iso: live.text(v.iso) })),
    Match.tag("Truncated", (v) =>
      DataValueTags.cases.Truncated.make({ ...v, preview: live.text(v.preview) })
    ),
    Match.exhaustive
  );
};

const JSON_STRING = /"(?:\\.|[^"\\])*"/gs;

const jsonString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

const anyJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

/** Each string of a JSON text scrubbed on its own, so numbers and the document's shape stay. */
const scrubJsonStrings = (text: string, known: Known) => {
  if (Option.isNone(anyJson(text))) return scrubCellText(text, known);

  return text.replace(JSON_STRING, (quoted) =>
    Option.match(jsonString(quoted), {
      onNone: () => scrubCellText(quoted, known),
      onSome: (value) => {
        const safe = scrubCellText(value, known);

        return safe === value ? quoted : JSON.stringify(safe);
      },
    })
  );
};

/** `value` with the credential shapes Data output hides in a cell's text hidden too (V-299). */
const scrubCredentialText = (value: DataValue, known: Known): DataValue => {
  if (Predicate.isString(value)) return scrubCellText(value, known);

  if (value === null || !Predicate.isObject(value)) return value;

  return Match.value(value).pipe(
    Match.tag("Json", (v) =>
      DataValueTags.cases.Json.make({
        text: scrubJsonStrings(maskJsonCredentials(v.text, credentialColumn), known),
      })
    ),
    Match.tag("Truncated", (v) =>
      DataValueTags.cases.Truncated.make({ ...v, preview: scrubCellText(v.preview, known) })
    ),
    Match.orElse((v) => v)
  );
};

/**
 * A value scrubbed of known credentials, live Secret Request values and the shapes Data output
 * hides, and a Json value of everything under credential keys.
 */
export const scrubWriteValue = (value: DataValue, known: Known): DataValue =>
  scrubCredentialText(liveDataValue(scrubDataValue(value, known)), known);

export type Tokens = ReturnType<typeof sqlTokens>;

type Range = { start: number; end: number };

const opens = (token: Tokens[number]) => token.word === "(" || token.word === "[";

const closes = (token: Tokens[number]) => token.word === ")" || token.word === "]";

/** Index of the bracket closing the one at `open`, or -1 when it never closes. */
export function closing(tokens: Tokens, open: number) {
  let depth = 0;

  for (let i = open; i < tokens.length; i++) {
    if (opens(tokens[i]!)) depth++;
    else if (closes(tokens[i]!) && --depth === 0) return i;
  }

  return -1;
}

/** Splits at commas outside any parentheses or brackets. */
export function commaList(tokens: Tokens) {
  const items: Array<Tokens> = [[]];
  let depth = 0;

  for (const token of tokens) {
    if (opens(token)) depth++;
    else if (closes(token)) depth--;

    if (depth === 0 && token.word === ",") items.push([]);
    else items.at(-1)!.push(token);
  }

  return items;
}

const span = (tokens: Tokens): Range => ({ start: tokens[0]!.start, end: tokens.at(-1)!.end });

const namesCredential = (tokens: Tokens) => tokens.some((token) => credentialColumn(token.raw));

/** `(a, b) = (x, y)` maps each value to its column; any other right side is redacted whole. */
function tupleRanges(assignment: Tokens): Array<Range> | undefined {
  const close = closing(assignment, 0);

  if (close < 0 || assignment[close + 1]?.word !== "=") return undefined;
  const columns = commaList(assignment.slice(1, close));
  const value = assignment.slice(close + 2);

  if (!columns.some(namesCredential)) return namesCredential(assignment) ? [span(assignment)] : [];
  const open = value[0]?.word === "ROW" ? 1 : 0;
  const values = value[open]?.word === "(" ? commaList(value.slice(open + 1, -1)) : [];

  if (
    closing(value, open) !== value.length - 1 ||
    values.length !== columns.length ||
    values.some((item) => item.length === 0 || ["SELECT", "WITH", "VALUES"].includes(item[0]!.word))
  )
    return value.length ? [span(value)] : undefined;

  return values
    .filter((item, i) => namesCredential(columns[i]!) || namesCredential(item))
    .map(span);
}

/** Tracks bracket and CASE nesting; AND and OR split a WHERE clause only outside both. */
function nesting() {
  let depth = 0;
  let cases = 0;

  return (token: Tokens[number]) => {
    if (opens(token)) depth++;
    else if (closes(token)) depth--;
    else if (depth === 0 && token.word === "CASE") cases++;
    else if (depth === 0 && token.word === "END") cases--;

    return depth === 0 && cases === 0;
  };
}

/** Splits a WHERE clause at top-level AND and OR, keeping BETWEEN's AND and CASE bodies whole. */
function predicates(clause: Tokens) {
  const items: Array<Tokens> = [[]];
  const atTop = nesting();
  let between = false;

  for (const token of clause) {
    const top = atTop(token);
    const joins = top && (token.word === "AND" || token.word === "OR");

    if (top && token.word === "BETWEEN") between = true;

    if (joins && token.word === "AND" && between) between = false;
    else if (joins) {
      items.push([]);
      continue;
    }

    items.at(-1)!.push(token);
  }

  return items.filter((item) => item.length > 0);
}

/** A predicate naming a credential anywhere, `WHERE token = $1` included, keeps its params hidden. */
function whereRanges(tokens: Tokens, where: Tokens[number] | undefined): Array<Range> {
  if (where === undefined) return [];

  return predicates(tokens.filter((t) => t.start > where.start))
    .filter(namesCredential)
    .map(span);
}

function deleteRanges(plan: ReturnType<typeof writePlan>, mode: LexicalMode) {
  const tokens = sqlTokens(plan.sql, mode);

  return whereRanges(
    tokens,
    topLevel(tokens).find((token) => token.word === "WHERE")
  );
}

function assignmentRanges(plan: ReturnType<typeof writePlan>, mode: LexicalMode) {
  const tokens = sqlTokens(plan.sql, mode);
  const top = topLevel(tokens);
  const set = top.find((token) => token.word === "SET");

  if (set === undefined) return undefined;
  const where = top.find((token) => token.word === "WHERE" && token.start > set.start);
  const clause = tokens.filter((t) => t.start > set.start && (!where || t.start < where.start));
  const ranges = whereRanges(tokens, where);

  for (const assignment of commaList(clause)) {
    if (assignment.length === 0) return undefined;

    if (assignment[0]!.word === "(") {
      const tuple = tupleRanges(assignment);

      if (tuple === undefined) return undefined;
      ranges.push(...tuple);
      continue;
    }

    const equals = assignment.findIndex((token) => token.word === "=");

    if (equals < 0) return undefined;

    if (namesCredential(assignment)) ranges.push(span(assignment));
  }

  return ranges;
}

function parameterIndexes(tokens: Tokens, engine: LexicalMode["engine"]) {
  let position = 0;

  return tokens.flatMap((token, i) => {
    if (engine === "mysql" && token.word === "?") return [{ ...token, index: position++ }];

    if (engine !== "postgres" || token.raw !== "$") return [];
    let digits = "";

    for (let next = tokens[i + 1]; next?.start === token.end + digits.length;) {
      if (!/^\d$/.test(next.raw)) break;
      digits += next.raw;
      next = tokens[i + 1 + digits.length];
    }

    return digits ? [{ ...token, index: Number(digits) - 1 }] : [];
  });
}

/** Which columns of an INSERT's list name a credential; the table's own columns without a list. */
function insertColumns(tokens: Tokens, table: ReadonlyArray<string> | undefined) {
  if (tokens[0]?.word === "VALUES" && table !== undefined)
    return { credentials: table.map(credentialColumn), values: 1 };
  const end = tokens[0]?.word === "(" ? closing(tokens, 0) : -1;

  if (end < 0 || tokens[end + 1]?.word !== "VALUES") return undefined;

  return { credentials: commaList(tokens.slice(1, end)).map(namesCredential), values: end + 2 };
}

function insertRanges(
  plan: ReturnType<typeof writePlan>,
  mode: LexicalMode,
  table: ReadonlyArray<string> | undefined
) {
  const tokens = sqlTokens(plan.sql.slice(plan.targetEnd), mode);
  const columns = insertColumns(tokens, table);

  if (columns === undefined) return undefined;
  const ranges: Array<Range> = [];

  for (let i = columns.values; i < tokens.length; i++) {
    const word = tokens[i]!.word;

    if (word === "," || word === "ROW") continue;

    if (word !== "(") return undefined;
    const close = closing(tokens, i);
    const values = commaList(tokens.slice(i + 1, close));

    if (close < 0 || values.length !== columns.credentials.length) return undefined;

    for (const [column, value] of values.entries())
      if (value.length && (columns.credentials[column] === true || namesCredential(value))) {
        const range = span(value);
        ranges.push({ start: range.start + plan.targetEnd, end: range.end + plan.targetEnd });
      }

    i = close;
  }

  return ranges;
}

interface WrittenTable {
  readonly schema?: string;
  readonly table: string;
  /** Its columns in order, once read from the catalog. */
  readonly columns?: ReadonlyArray<string>;
}

type Plan = ReturnType<typeof writePlan>;

/** Where a value stands for a credential; undefined when any value may. */
function credentialRanges(plan: Plan, mode: LexicalMode, resolved?: WrittenTable) {
  // A table that names a credential (`api_tokens`, `secrets`), as written or resolved, hides all.
  if ([plan.target, resolved].some((target) => target !== undefined && credentialTable(target)))
    return undefined;

  return Match.value(plan.keyword).pipe(
    Match.when("UPDATE", () => assignmentRanges(plan, mode)),
    Match.when("INSERT", () => insertRanges(plan, mode, resolved?.columns)),
    Match.when("DELETE", () => deleteRanges(plan, mode)),
    Match.orElse(() => (namesCredential(sqlTokens(plan.sql, mode)) ? undefined : []))
  );
}

/** Whether a DDL statement defines a routine, whose body is a literal but also code. */
export const definesRoutine = (plan: Plan, mode: LexicalMode) =>
  plan.ddl &&
  sqlTokens(plan.sql, mode)
    .slice(0, 5)
    .some(({ word }) => word === "FUNCTION" || word === "PROCEDURE");

/** A DDL statement's strings next to a credential's name: a column's default, a role's password. */
function ddlLiteralRanges(plan: Plan, mode: LexicalMode): Array<Range> {
  if (plan.keyword === "COMMENT" || definesRoutine(plan, mode)) return [];
  const items: Array<Tokens> = [[]];

  for (const token of sqlTokens(plan.sql, mode))
    if (token.word === ",") items.push([]);
    else items.at(-1)!.push(token);

  return items
    .filter(namesCredential)
    .flatMap((item) => item.filter((token) => token.word === "literal" && !/^["`]/.test(token.raw)))
    .map(({ start, end }) => ({ start, end }));
}

/** Where a literal in the statement stands for a credential; undefined when any literal may. */
export function literalRanges(plan: Plan, mode: LexicalMode, resolved?: WrittenTable) {
  if (plan.ddl) return ddlLiteralRanges(plan, mode);
  const ranges = credentialRanges(plan, mode, resolved);

  if (ranges !== undefined || [plan.target, resolved].some((t) => t && credentialTable(t)))
    return ranges;

  // Its columns can't be paired with its values, as in INSERT … SELECT.
  return namesCredential(sqlTokens(plan.sql, mode)) || resolved?.columns?.some(credentialColumn)
    ? undefined
    : [];
}

export function writeParams(
  plan: Plan,
  mode: LexicalMode,
  params: ReadonlyArray<DataValue>,
  known: ReadonlyArray<Redacted.Redacted<string>>,
  resolved?: WrittenTable
) {
  const ranges = credentialRanges(plan, mode, resolved);
  const sensitive = new Set<number>();

  for (const token of parameterIndexes(sqlTokens(plan.sql, mode), mode.engine))
    if (
      ranges === undefined ||
      ranges.some((range) => token.start >= range.start && token.start < range.end)
    )
      sensitive.add(token.index);

  return params.map((value, i) =>
    sensitive.has(i) ? "[redacted]" : scrubWriteValue(value, known)
  );
}

const READ_MODES: ReadonlyArray<ReadMode> = [
  { engine: "postgres" },
  { engine: "mysql", sqlMode: "" },
  { engine: "sqlite" },
];

/** A credential's name anywhere in the SQL: a word, `api-key`, or a quoted `"recovery code"`. */
const sqlNamesCredential = (sql: string) => {
  if (sql.split(/[^\p{L}\p{N}_-]+/u).some((part) => part !== "" && credentialColumn(part)))
    return true;

  const readings = READ_MODES.flatMap((mode) => readTokens(sql, mode) ?? []);

  // No engine can split it, as with `U&"\0070assword"`: its names are unknown.
  return (
    (readings.length === 0 && sql.trim() !== "") ||
    /\bu&\s*"/iu.test(sql) ||
    readings.some((token) => token.kind === "name" && credentialColumn(token.lower))
  );
};

/** A read's params for the Query Log: all hidden when the SQL names a credential. */
export function readParams(
  sql: string,
  params: ReadonlyArray<DataValue>,
  known: ReadonlyArray<Redacted.Redacted<string>>
) {
  const named = sqlNamesCredential(sql);

  return params.map((value) => (named ? "[redacted]" : scrubWriteValue(value, known)));
}
