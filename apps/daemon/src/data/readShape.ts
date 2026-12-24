/** What a read statement's tokens do with its tables: whole rows, renamed columns, set operations. */
import type { ReadToken } from "./readTokens.ts";

type Tokens = ReadonlyArray<ReadToken>;

/**
 * Words PostgreSQL never takes as a table's name or alias. Any other word may be one, `first` and
 * `rows` too; SQLite takes even these as a CTE's name, which `renamesColumns` allows for.
 */
const RESERVED = new Set(
  (
    "all analyse analyze and any array as asc asymmetric authorization binary both case cast check " +
    "collate collation column concurrently constraint create cross default deferrable desc " +
    "distinct do else end except false fetch for foreign freeze from full grant group having " +
    "ilike in initially inner intersect into is isnull join lateral leading left like limit " +
    "natural not notnull null offset on only or order outer overlaps placing primary references " +
    "returning right select similar some straight_join symmetric table tablesample then to " +
    "trailing true union unique using variadic when where window with"
  ).split(" ")
);

/** Words after which `(` opens a FROM item or a condition, not a list of new column names. */
const FROM_WORDS = new Set("from join straight_join lateral only cross natural".split(" "));

/** After one of these a name is read; after anything else (`expr name`, `AS name`) it is given. */
const READS_NEXT = new Set([
  ..."select distinct all where and or not on having when then else case in using".split(" "),
  ...", . ( = < > + - * / % | & ~ ! [".split(" "),
]);

/** What follows `AS` when it defines a query, not a name. */
const QUERY_OPENS = new Set(["(", "materialized", "not"]);

const symbol = (token: ReadToken | undefined, text: string) =>
  token?.kind === "symbol" && token.lower === text;

const word = (token: ReadToken | undefined, ...words: ReadonlyArray<string>) =>
  token?.kind === "word" && words.includes(token.lower);

export const isIdentifier = (token: ReadToken | undefined) =>
  token?.kind === "name" || token?.kind === "word";

const isName = (token: ReadToken | undefined) =>
  token?.kind === "name" || (token?.kind === "word" && !RESERVED.has(token.lower));

const sorts = (tokens: Tokens, i: number) =>
  word(tokens[i - 1], "by") && word(tokens[i - 2], "order", "group", "partition");

/** The statement gives this name to something: an alias, a table, a call. */
export const gives = (tokens: Tokens, i: number) => {
  const before = tokens[i - 1];

  return (
    tokens[i]!.clause === "from" ||
    symbol(tokens[i + 1], "(") ||
    before === undefined ||
    before.kind === "literal" ||
    before.kind === "name" ||
    (!READS_NEXT.has(before.lower) && !sorts(tokens, i))
  );
};

/** An item of a select list on its own: `SELECT a, t.b FROM`. */
export const plainItem = (tokens: Tokens, i: number) => {
  const [before, after] = [tokens[i - 1], tokens[i + 1]];

  return (
    tokens[i]!.clause === "select" &&
    (symbol(before, ",") || symbol(before, ".") || word(before, "select", "distinct", "all")) &&
    (after === undefined ||
      word(after, "from") ||
      [",", ")", ";"].some((text) => symbol(after, text)))
  );
};

/** Names in a FROM clause: tables and their aliases. */
export const fromNames = (tokens: Tokens) =>
  new Set(
    tokens.filter((token) => token.clause === "from" && isName(token)).map((token) => token.lower)
  );

/** `u.*` as a whole select item, which lists columns; anywhere else (`u.*::text`) it is a row. */
const listsColumns = (tokens: Tokens, star: number) => {
  let first = star;

  while (symbol(tokens[first - 1], ".")) first -= 2;
  const [before, after] = [tokens[first - 1], tokens[star + 1]];

  return (
    tokens[star]!.clause === "select" &&
    (symbol(before, ",") || word(before, "select", "distinct", "all")) &&
    (after === undefined ||
      word(after, "from", "union", "intersect", "except") ||
      [",", ")", ";"].some((text) => symbol(after, text)))
  );
};

/** A table, alias or CTE used as a value: `SELECT u`, `to_jsonb(u.*)`, or `u.row_to_json`. */
export const wholeRow = (
  tokens: Tokens,
  tables: ReadonlySet<string>,
  rowFunctions: ReadonlyArray<string>
) =>
  tokens.some((token, i) => {
    if (symbol(tokens[i - 1], "."))
      return (
        (symbol(token, "*") && !listsColumns(tokens, i)) ||
        (isIdentifier(token) && rowFunctions.includes(token.lower))
      );

    return (
      token.clause !== "from" &&
      isIdentifier(token) &&
      tables.has(token.lower) &&
      !symbol(tokens[i + 1], ".") &&
      !symbol(tokens[i + 1], "(")
    );
  });

const closing = (tokens: Tokens, open: number) => {
  let depth = 0;

  for (let i = open; i < tokens.length; i++) {
    if (symbol(tokens[i], "(")) depth++;
    else if (symbol(tokens[i], ")") && --depth === 0) return i;
  }

  return tokens.length;
};

/** A column alias list: `t(a, b)` after a FROM alias, `c(a, b) AS (…)` in a WITH or a view. */
export const renamesColumns = (tokens: Tokens) =>
  tokens.some((token, i) => {
    const named = tokens[i - 1];

    if (!symbol(token, "(") || !isIdentifier(named)) return false;
    const before = tokens[i - 2];

    if (named!.clause === "from" && !word(named, ...FROM_WORDS, "as"))
      return (isIdentifier(before) && !word(before, ...FROM_WORDS)) || symbol(before, ")");
    const close = closing(tokens, i);

    return (
      word(tokens[close + 1], "as") &&
      (QUERY_OPENS.has(tokens[close + 2]?.lower ?? "") || word(tokens[close + 2], "select", "with"))
    );
  });

export const combines = (tokens: Tokens) =>
  tokens.some((token) => word(token, "union", "intersect", "except"));

/** Columns taken without naming them: `*`, `t.*` or `TABLE t`; `count(*)` and `a * b` aren't. */
export const takesAll = (tokens: Tokens) =>
  tokens.some((token, i) => {
    if (word(token, "table")) return true;

    if (!symbol(token, "*")) return false;
    const [before, after] = [tokens[i - 1], tokens[i + 1]];

    if (symbol(before, "(") && symbol(after, ")")) return false;

    const operand =
      isName(before) ||
      before?.kind === "literal" ||
      symbol(before, ")") ||
      /^[\d.]*\d$/.test(before?.lower ?? "");

    const follows =
      isName(after) ||
      after?.kind === "literal" ||
      symbol(after, "(") ||
      /^\d/.test(after?.lower ?? "");

    return !(operand && follows);
  });
