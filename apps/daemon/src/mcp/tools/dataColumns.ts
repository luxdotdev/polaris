/**
 * Which result columns of a read may carry a credential their names don't show: an alias, an
 * aggregate, an expression or a whole row over one. Read from the SQL's words, so it fails closed.
 */
import { credentialColumn, credentialTable } from "../../data/writeRedaction.ts";

interface Token {
  readonly lower: string;
  readonly clause: Clause;
  readonly quoted: boolean;
}

type Clause = "select" | "from" | "other";

const TOKEN = /[\p{L}_][\p{L}\p{N}_$]*|\S/gu;

const WORD = /^[\p{L}_]/u;

const KEYWORDS = new Set(
  (
    "select distinct all from join where and or not on using by group order having limit offset " +
    "when then else case end is null in like ilike between as union intersect except with " +
    "returning lateral inner left right full outer cross natural into values set update asc desc " +
    "exists any some true false window over partition filter fetch first next rows row only for " +
    "straight_join cast collate escape similar to interval"
  ).split(" ")
);

const CLAUSE = new Map<string, Clause>([
  ["select", "select"],
  ["from", "from"],
  ["join", "from"],
  ["straight_join", "from"],
  ..."on using where group order having limit offset union intersect except window returning fetch for"
    .split(" ")
    .map((word) => [word, "other"] as const),
]);

/** The SQL's words and punctuation, each with the clause it sits in; quotes are left out. */
const tokensOf = (sql: string): ReadonlyArray<Token> => {
  const clauses: Clause[] = ["other"];
  const tokens: Token[] = [];

  let quoted = false;

  for (const { 0: raw, index } of sql.matchAll(TOKEN)) {
    if (raw === '"' || raw === "`") {
      quoted = !quoted;
      continue;
    }

    const lower = raw.toLowerCase();

    const wrapped =
      /["`]/u.test(sql[index - 1] ?? "") && sql[index + raw.length] === sql[index - 1];

    if (raw === "(") clauses.push("other");
    else if (raw === ")" && clauses.length > 1) clauses.pop();
    else clauses[clauses.length - 1] = CLAUSE.get(lower) ?? clauses.at(-1)!;

    tokens.push({ lower, clause: clauses.at(-1)!, quoted: quoted || wrapped });
  }

  return tokens;
};

const isName = (token: Token | undefined) =>
  token !== undefined && WORD.test(token.lower) && (token.quoted || !KEYWORDS.has(token.lower));

const COMMENT = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|#[^\n]*/gu;

/** An item of a select list on its own: `SELECT a, t.b FROM`. */
const plainItem = (tokens: ReadonlyArray<Token>, i: number) =>
  tokens[i]!.clause === "select" &&
  [",", ".", "select", "distinct", "all"].includes(tokens[i - 1]?.lower ?? "") &&
  [",", "from", ")", ";", undefined].includes(tokens[i + 1]?.lower);

/** The word names something the result may hold under another name: an alias, a call, a table. */
const defines = (tokens: ReadonlyArray<Token>, i: number) => {
  const before = tokens[i - 1];

  return (
    tokens[i]!.clause === "from" ||
    before?.lower === "as" ||
    before?.lower === ")" ||
    before?.lower === "'" ||
    /^\d$/.test(before?.lower ?? "") ||
    isName(before) ||
    (before?.lower === "(" && isName(tokens[i - 2])) ||
    tokens[i + 1]?.lower === "("
  );
};

/** A table or alias of the FROM clause used as a value: `SELECT u`, `row_to_json(u)`, `t.*`. */
const wholeRow = (tokens: ReadonlyArray<Token>, tables: ReadonlySet<string>) =>
  tokens.some(
    (token, i) =>
      token.clause !== "from" &&
      tables.has(token.lower) &&
      tokens[i - 1]?.lower !== "." &&
      (tokens[i + 1]?.lower !== "." || tokens[i + 2]?.lower === "*")
  );

const DEPTH = new Map([
  ["(", 1],
  [")", -1],
]);

/** Where the parenthesis opened at `open` closes. */
const closing = (tokens: ReadonlyArray<Token>, open: number) => {
  let depth = 0;

  for (let i = open; i < tokens.length; i++) {
    depth += DEPTH.get(tokens[i]!.lower) ?? 0;

    if (depth === 0) return i;
  }

  return tokens.length;
};

/** A column alias list: `t(a, b)` after a FROM-clause alias, or `c(a, b) AS (…)` in a WITH. */
const aliasList = (tokens: ReadonlyArray<Token>, i: number) =>
  tokens[i]!.lower === "(" &&
  isName(tokens[i - 1]) &&
  ((tokens[i - 1]!.clause === "from" &&
    (isName(tokens[i - 2]) || ["as", ")"].includes(tokens[i - 2]?.lower ?? ""))) ||
    tokens[closing(tokens, i) + 1]?.lower === "as");

/** A clause word between quotes: a quoted name (`"on"`) or a real clause between two names. */
const QUOTED_CLAUSE = new RegExp(`["\`](?:${[...CLAUSE.keys()].join("|")})["\`]`, "iu");

/** SQL whose column names the tokens can't follow: a column alias list, also behind a comment. */
const unreadable = (sql: string, tokens: ReadonlyArray<Token>) => {
  const uncommented = tokensOf(sql.replace(COMMENT, " "));

  return (
    /""|``|\bu&/iu.test(sql) ||
    QUOTED_CLAUSE.test(sql) ||
    tokens.some((_, i) => aliasList(tokens, i)) ||
    uncommented.some((_, i) => aliasList(uncommented, i))
  );
};

/**
 * For each result column, whether to hide it: one named like a table of the FROM clause (a whole
 * row), and, when the SQL names a credential or uses a whole row, every one the SQL doesn't select
 * as a plain column under its own name.
 */
export const hiddenColumns = (
  sql: string,
  names: ReadonlyArray<string>
): ReadonlyArray<boolean> => {
  const tokens = tokensOf(sql);

  const tables = new Set(
    tokens.filter((token) => token.clause === "from" && isName(token)).map((token) => token.lower)
  );

  if (unreadable(sql, tokens)) return names.map(() => true);

  const sensitive =
    tokens.some(
      (token) =>
        WORD.test(token.lower) &&
        (credentialColumn(token.lower) || credentialTable({ table: token.lower }))
    ) || wholeRow(tokens, tables);

  return names.map((name) => {
    const lower = name.toLowerCase();

    if (tables.has(lower)) return true;

    if (!sensitive) return false;
    const at = tokens.flatMap((token, i) => (token.lower === lower ? [i] : []));

    return (
      at.length === 0 || at.some((i) => defines(tokens, i)) || !at.some((i) => plainItem(tokens, i))
    );
  });
};
