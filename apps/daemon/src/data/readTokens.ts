/** One read statement's words, names and literals, as its own server splits them. */
import { tokenAt, type LexicalMode } from "./guard.ts";
import { sqliteTokens } from "./sqlite/guard.ts";

export type ReadMode = LexicalMode | { readonly engine: "sqlite" };

export type Clause = "select" | "from" | "other";

export interface ReadToken {
  /** Lower-case text; a quoted name or literal without its quotes. */
  readonly lower: string;
  /** word: unquoted, a keyword or a name; name: quoted. */
  readonly kind: "word" | "name" | "literal" | "symbol";
  readonly clause: Clause;
}

type Lexeme = Omit<ReadToken, "clause">;

const CLAUSE = new Map<string, Clause>([
  ["select", "select"],
  ["from", "from"],
  ["join", "from"],
  ["straight_join", "from"],
  ..."on using where group order having limit offset union intersect except window returning fetch for"
    .split(" ")
    .map((word) => [word, "other"] as const),
]);

const WORD = /^[\w$\u0080-\uffff]/;

/** A literal's text; backslashes go, so `'e\mail'` reads as the `email` MySQL names a column. */
const literalText = (raw: string) => {
  const inner = /^['"]/.test(raw) ? raw.slice(1, -1).replace(/(['"])\1/g, "$1") : raw;

  return inner.replace(/\\(.)/gs, "$1").toLowerCase();
};

const serverLexemes = (sql: string, mode: LexicalMode): Lexeme[] => {
  const lexemes: Lexeme[] = [];

  for (let i = 0; i < sql.length;) {
    const { end, token, identifier } = tokenAt(sql, i, mode);
    const raw = sql.slice(i, end);
    i = end;

    if (token === undefined) continue;

    if (identifier !== undefined)
      lexemes.push({
        lower: identifier.toLowerCase(),
        kind: token === "literal" ? "name" : "word",
      });
    else if (token === "literal") lexemes.push({ lower: literalText(raw), kind: "literal" });
    else lexemes.push({ lower: raw.toLowerCase(), kind: "symbol" });
  }

  // `U&"p\\0061ss"` spells a name in escapes; the read guard refuses it too.
  if (lexemes.some((lexeme, i) => lexeme.lower === "u" && lexemes[i + 1]?.lower === "&"))
    throw new Error("Unicode-escaped identifier");

  return lexemes;
};

const sqliteLexemes = (sql: string): Lexeme[] =>
  sqliteTokens(sql).map(({ text }) => {
    if (text.startsWith("'")) return { lower: literalText(text), kind: "literal" };

    if (/^["`[]./s.test(text)) {
      const close = text.at(-1)!;

      return {
        lower: text
          .slice(1, -1)
          .replaceAll(close + close, close)
          .toLowerCase(),
        kind: "name",
      };
    }

    return { lower: text.toLowerCase(), kind: WORD.test(text) ? "word" : "symbol" };
  });

/** A parenthesis here holds a FROM item, `(users u JOIN …)`, not a call's arguments. */
const opensItem = (before: Lexeme | undefined) =>
  before !== undefined &&
  before.kind !== "name" &&
  ["from", "join", "straight_join", "lateral", ",", "("].includes(before.lower);

/** The statement's tokens, each with the clause it sits in; undefined when it can't be split. */
export const readTokens = (sql: string, mode: ReadMode): ReadonlyArray<ReadToken> | undefined => {
  let lexemes: Lexeme[];

  try {
    lexemes = mode.engine === "sqlite" ? sqliteLexemes(sql) : serverLexemes(sql, mode);
  } catch {
    return undefined;
  }

  const levels: Array<{ clause: Clause; selects: boolean }> = [{ clause: "other", selects: false }];

  return lexemes.map((lexeme, i) => {
    if (lexeme.lower === "(" && lexeme.kind === "symbol")
      levels.push({
        clause: levels.at(-1)!.clause === "from" && opensItem(lexemes[i - 1]) ? "from" : "other",
        selects: false,
      });
    else if (lexeme.lower === ")" && lexeme.kind === "symbol" && levels.length > 1) levels.pop();
    const level = levels.at(-1)!;
    const clause = lexeme.kind === "word" ? CLAUSE.get(lexeme.lower) : undefined;

    // `extract(year FROM at)` and `IS DISTINCT FROM x` name no table.
    const names =
      lexeme.lower !== "from" || (level.selects && lexemes[i - 1]?.lower !== "distinct");

    if (clause !== undefined && names) level.clause = clause;
    level.selects ||= clause === "select";

    return { ...lexeme, clause: level.clause };
  });
};
