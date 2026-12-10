/** Credential bindings are scrubbed before the approval is persisted, using the server's lexical mode. */
import { DataValueTags, scrubDataValue, type DataValue } from "@polaris/protocol";
import { Match, Predicate, type Redacted } from "effect";
import { credentialName } from "../secrets/credentialNames.ts";
import type { LexicalMode } from "./guard.ts";
import { maskJsonCredentials } from "./jsonCredentials.ts";
import { sqlTokens, topLevel, type writePlan } from "./writeSql.ts";

const credentialWord =
  /password|passwd|passphrase|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|credential/i;

/** Substring matches keep writes fail-closed for names like `usertoken`; key parts add `pwd`, `pin`, `otp`. */
export const credentialColumn = (name: string) => credentialWord.test(name) || credentialName(name);

/** A table named like a credential (`api_tokens`, `secrets`): every value written to it is hidden. */
export const credentialTable = (name: string) => credentialWord.test(name);

/** A value scrubbed of known credentials, and a Json value of everything under credential keys. */
export const scrubWriteValue = (
  value: DataValue,
  known: ReadonlyArray<Redacted.Redacted<string>>
): DataValue => {
  const scrubbed = scrubDataValue(value, known);

  return Predicate.isTagged(scrubbed, "Json")
    ? DataValueTags.cases.Json.make({ text: maskJsonCredentials(scrubbed.text, credentialColumn) })
    : scrubbed;
};

type Tokens = ReturnType<typeof sqlTokens>;

type Range = { start: number; end: number };

const opens = (token: Tokens[number]) => token.word === "(" || token.word === "[";

const closes = (token: Tokens[number]) => token.word === ")" || token.word === "]";

/** Index of the bracket closing the one at `open`, or -1 when it never closes. */
function closing(tokens: Tokens, open: number) {
  let depth = 0;

  for (let i = open; i < tokens.length; i++) {
    if (opens(tokens[i]!)) depth++;
    else if (closes(tokens[i]!) && --depth === 0) return i;
  }

  return -1;
}

/** Splits at commas outside any parentheses or brackets. */
function commaList(tokens: Tokens) {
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

function insertRanges(plan: ReturnType<typeof writePlan>, mode: LexicalMode) {
  const tokens = sqlTokens(plan.sql.slice(plan.targetEnd), mode);
  const end = tokens[0]?.word === "(" ? closing(tokens, 0) : -1;

  if (end < 0 || tokens[end + 1]?.word !== "VALUES") return undefined;
  const columns = commaList(tokens.slice(1, end));
  const ranges: Array<Range> = [];

  for (let i = end + 2; i < tokens.length; i++) {
    const word = tokens[i]!.word;

    if (word === "," || word === "ROW") continue;

    if (word !== "(") return undefined;
    const close = closing(tokens, i);
    const values = commaList(tokens.slice(i + 1, close));

    if (close < 0 || values.length !== columns.length) return undefined;

    for (const [column, value] of values.entries())
      if (value.length && (namesCredential(columns[column]!) || namesCredential(value))) {
        const range = span(value);
        ranges.push({ start: range.start + plan.targetEnd, end: range.end + plan.targetEnd });
      }

    i = close;
  }

  return ranges;
}

export function writeParams(
  plan: ReturnType<typeof writePlan>,
  mode: LexicalMode,
  params: ReadonlyArray<DataValue>,
  known: ReadonlyArray<Redacted.Redacted<string>>
) {
  const tokens = sqlTokens(plan.sql, mode);
  const sensitive = new Set<number>();
  // A table that names a credential (`api_tokens`, `secrets`) hides every binding.
  const hidden = plan.target !== undefined && credentialTable(plan.target.table);

  const ranges = hidden
    ? undefined
    : Match.value(plan.keyword).pipe(
        Match.when("UPDATE", () => assignmentRanges(plan, mode)),
        Match.when("INSERT", () => insertRanges(plan, mode)),
        Match.when("DELETE", () => deleteRanges(plan, mode)),
        Match.orElse(() => (namesCredential(tokens) ? undefined : []))
      );

  for (const token of parameterIndexes(tokens, mode.engine))
    if (
      ranges === undefined ||
      ranges.some((range) => token.start >= range.start && token.start < range.end)
    )
      sensitive.add(token.index);

  return params.map((value, i) =>
    sensitive.has(i) ? "[redacted]" : scrubWriteValue(value, known)
  );
}

/** A read's params for the Query Log: all hidden when any word of the SQL names a credential. */
export function readParams(
  sql: string,
  params: ReadonlyArray<DataValue>,
  known: ReadonlyArray<Redacted.Redacted<string>>
) {
  const named = sql.split(/[^\p{L}\p{N}_]+/u).some((word) => word !== "" && credentialColumn(word));

  return params.map((value) => (named ? "[redacted]" : scrubWriteValue(value, known)));
}
