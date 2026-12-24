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

/**
 * Words the engine reserves that `(` may follow in a FROM clause without naming anything. Only
 * reserved words belong here: an engine takes any other as a table's name or alias.
 */
const FROM_SYNTAX = {
  postgres: new Set("from join lateral only tablesample using as".split(" ")),
  mysql: new Set("from join straight_join lateral using as index key partition".split(" ")),
  sqlite: new Set("from join using as".split(" ")),
};

export const fromSyntax = (mode: ReadMode): ReadonlySet<string> => FROM_SYNTAX[mode.engine];

/** Words that end a FROM clause; all are reserved, or taken as a name only after `AS`. */
const ENDS_FROM = new Set(
  "where group order having limit offset union intersect except window returning fetch for".split(
    " "
  )
);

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

interface Level {
  clause: Clause;
  /** A SELECT began here, so a `from` here opens its tables; `extract(year FROM at)` doesn't. */
  selects: boolean;
  /** In a join's ON or USING, which a comma or another JOIN ends. */
  joining: boolean;
}

const isSymbol = (lexeme: Lexeme | undefined, text: string) =>
  lexeme?.kind === "symbol" && lexeme.lower === text;

/** Moves the level on at a word that is syntax there. */
const enter = (level: Level, word: string, syntax: ReadonlySet<string>, compares: boolean) => {
  if (word === "select") Object.assign(level, { clause: "select", selects: true, joining: false });
  else if (word === "from" && level.selects && !compares)
    Object.assign(level, { clause: "from", joining: false });
  else if (ENDS_FROM.has(word)) Object.assign(level, { clause: "other", joining: false });
  else if (level.clause === "from" && (word === "on" || word === "using"))
    Object.assign(level, { clause: "other", joining: true });
  else if (level.joining && word.endsWith("join") && syntax.has(word))
    Object.assign(level, { clause: "from", joining: false });
};

/** Each lexeme with its clause, telling keywords from the same words used as names. */
const withClauses = (lexemes: ReadonlyArray<Lexeme>, syntax: ReadonlySet<string>): ReadToken[] => {
  const levels: Level[] = [{ clause: "other", selects: false, joining: false }];
  let before: Lexeme | undefined;
  let afterAs = false;

  return lexemes.map((lexeme, i) => {
    let level = levels.at(-1)!;

    // After a dot any word is a name, and after AS any but the SELECT of a view's definition.
    const keyword =
      lexeme.kind === "word" &&
      !isSymbol(before, ".") &&
      (!afterAs || (lexeme.lower === "select" && !level.selects));

    if (isSymbol(lexeme, "(") || isSymbol(lexeme, "[")) {
      const item =
        level.clause === "from" &&
        lexeme.lower === "(" &&
        (before?.kind === "symbol" || (before?.kind === "word" && syntax.has(before.lower)));

      levels.push({ clause: item ? "from" : "other", selects: false, joining: false });
    } else if ((isSymbol(lexeme, ")") || isSymbol(lexeme, "]")) && levels.length > 1) levels.pop();
    else if (isSymbol(lexeme, ",") && level.joining)
      Object.assign(level, { clause: "from", joining: false });
    else if (keyword) {
      const compares =
        before?.lower === "distinct" && ["is", "not"].includes(lexemes[i - 2]?.lower ?? "");

      enter(level, lexeme.lower, syntax, compares);
    }

    before = lexeme;
    afterAs = keyword && lexeme.lower === "as";
    level = levels.at(-1)!;

    return { ...lexeme, clause: level.clause };
  });
};

/** The statement's tokens, each with the clause it sits in; undefined when it can't be split. */
export const readTokens = (sql: string, mode: ReadMode): ReadonlyArray<ReadToken> | undefined => {
  try {
    return withClauses(
      mode.engine === "sqlite" ? sqliteLexemes(sql) : serverLexemes(sql, mode),
      fromSyntax(mode)
    );
  } catch {
    return undefined;
  }
};
