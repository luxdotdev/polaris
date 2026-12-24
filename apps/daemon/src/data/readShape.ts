/** What a read statement's tokens do with its tables: whole rows, renamed columns, set operations. */
import type { ReadToken } from "./readTokens.ts";

type Tokens = ReadonlyArray<ReadToken>;

const KEYWORDS = new Set(
  (
    "select distinct all from join where and or not on using by group order having limit offset " +
    "when then else case end is null in like ilike between as union intersect except with " +
    "returning lateral inner left right full outer cross natural into values set update asc desc " +
    "exists any some true false window over partition filter fetch first next rows row only for " +
    "straight_join cast collate escape similar to interval"
  ).split(" ")
);

/** After one of these a name is read; after anything else (`expr name`, `AS name`) it is given. */
const READS_NEXT = new Set([
  ..."select distinct all where and or not on by having when then else case like ilike in between using div mod xor".split(
    " "
  ),
  ...", . ( = < > + - * / % | & ~ ! [".split(" "),
]);

const FUNCTION_LIKE = new Set(["(", "materialized", "not"]);

const symbol = (token: ReadToken | undefined, text: string) =>
  token?.kind === "symbol" && token.lower === text;

const word = (token: ReadToken | undefined, ...words: ReadonlyArray<string>) =>
  token?.kind === "word" && words.includes(token.lower);

export const isIdentifier = (token: ReadToken | undefined) =>
  token?.kind === "name" || token?.kind === "word";

const isName = (token: ReadToken | undefined) =>
  token?.kind === "name" || (token?.kind === "word" && !KEYWORDS.has(token.lower));

/** The statement gives this name to something: an alias, a table, a call. */
export const gives = (tokens: Tokens, i: number) => {
  const before = tokens[i - 1];

  return (
    tokens[i]!.clause === "from" ||
    symbol(tokens[i + 1], "(") ||
    before === undefined ||
    before.kind === "literal" ||
    before.kind === "name" ||
    !READS_NEXT.has(before.lower)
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

/** A table, alias or CTE used as a value: `SELECT u`, `to_jsonb(u.*)`, or `u.row_to_json`. */
export const wholeRow = (
  tokens: Tokens,
  tables: ReadonlySet<string>,
  rowFunctions: ReadonlyArray<string>
) =>
  tokens.some((token, i) => {
    if (symbol(tokens[i - 1], "."))
      return (
        (symbol(token, "*") && token.clause !== "select") ||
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
    if (!symbol(token, "(") || !isName(tokens[i - 1])) return false;
    const before = tokens[i - 2];

    if (tokens[i - 1]!.clause === "from")
      return isName(before) || word(before, "as") || symbol(before, ")");
    const close = closing(tokens, i);

    return (
      word(tokens[close + 1], "as") &&
      (FUNCTION_LIKE.has(tokens[close + 2]?.lower ?? "") ||
        word(tokens[close + 2], "select", "with"))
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
