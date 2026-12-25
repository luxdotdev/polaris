/** One read statement's words, names and literals, as its own server splits them. */
import { tokenAt, type LexicalMode } from "./guard.ts";
import { sqliteTokens } from "./sqlite/guard.ts";

export type ReadMode = LexicalMode | { readonly engine: "sqlite" };

export type Clause = "select" | "from" | "other";

export interface ReadToken {
  /** Lower-case text; a quoted name or literal without its quotes. */
  readonly lower: string;
  /** Identifier or SQLite string spelling before case folding. */
  readonly text?: string | undefined;
  /** word: unquoted, a keyword or a name; name: quoted. */
  readonly kind: "word" | "name" | "literal" | "symbol";
  readonly clause: Clause;
  readonly start: number;
  readonly end: number;
}

type Span = Pick<ReadToken, "start" | "end">;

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

const ENDS = "where group order having limit";

/**
 * Words that end a FROM clause; PostgreSQL and MySQL 8 take these as a name only after `AS`. SQLite
 * takes more words as aliases and has no whole rows, so there a FROM clause read as too long is safe.
 */
const ENDS_FROM = {
  postgres: new Set(
    `${ENDS} offset union intersect except window returning fetch for into`.split(" ")
  ),
  mysql: new Set(`${ENDS} union except window for lock into`.split(" ")),
  sqlite: new Set(ENDS.split(" ")),
};

/** Words that end one only since this version of MySQL; before it they may be a table's alias. */
const ENDS_FROM_SINCE = new Map([
  ["intersect", 80_031],
  ["qualify", 80_400],
]);

/** Whether a word ends a FROM clause, given the keywords just before it, latest first. */
const endsFrom = (word: string, mode: ReadMode, [before]: ReadonlyArray<string>) => {
  if (mode.engine !== "mysql") return ENDS_FROM[mode.engine].has(word);

  // An index hint goes on with the FROM clause: `USE INDEX FOR ORDER BY (k)`.
  if (before === "for" || (word === "for" && (before === "index" || before === "key")))
    return false;
  const since = ENDS_FROM_SINCE.get(word);

  return since === undefined ? ENDS_FROM.mysql.has(word) : (mode.version ?? 0) >= since;
};

/** Whether the bracket after these keywords, latest first, lists indexes or partitions. */
const listsParts = ([last = "", before]: ReadonlyArray<string>) =>
  ["index", "key", "partition"].includes(last) || (last === "join" && before === "for");

const WORD = /^[\w$\u0080-\uffff]/;

/** A literal's text; backslashes go, so `'e\mail'` reads as the `email` MySQL names a column. */
const literalText = (raw: string) => {
  const inner = /^['"]/.test(raw) ? raw.slice(1, -1).replace(/(['"])\1/g, "$1") : raw;

  return inner.replace(/\\(.)/gs, "$1").toLowerCase();
};

const serverLiteral = (raw: string, mode: LexicalMode): Omit<Lexeme, keyof Span> => {
  const quote = raw[0]!;

  const text =
    mode.engine === "mysql" && !raw.includes("\\")
      ? raw.slice(1, -1).replaceAll(quote + quote, quote)
      : undefined;

  return { lower: literalText(raw), kind: "literal", text };
};

const serverLexemes = (sql: string, mode: LexicalMode): Lexeme[] => {
  const lexemes: Lexeme[] = [];

  for (let i = 0; i < sql.length;) {
    const { end, token, identifier } = tokenAt(sql, i, mode);
    const start = i;
    const raw = sql.slice(start, end);
    i = end;

    if (token === undefined) continue;

    if (identifier !== undefined)
      lexemes.push({
        lower: identifier.toLowerCase(),
        text: token === "literal" ? identifier : raw,
        kind: token === "literal" ? "name" : "word",
        start,
        end,
      });
    else if (token === "literal") lexemes.push({ ...serverLiteral(raw, mode), start, end });
    else lexemes.push({ lower: raw.toLowerCase(), kind: "symbol", start, end });
  }

  // `U&"p\\0061ss"` spells a name in escapes; the read guard refuses it too.
  if (lexemes.some((lexeme, i) => lexeme.lower === "u" && lexemes[i + 1]?.lower === "&"))
    throw new Error("Unicode-escaped identifier");

  return lexemes;
};

const sqliteLexemes = (sql: string): Lexeme[] =>
  sqliteTokens(sql).map(({ text, start }) => {
    const end = start + text.length;

    if (text.startsWith("'")) {
      const value = text.slice(1, -1).replaceAll("''", "'");

      return { lower: value.toLowerCase(), text: value, kind: "literal", start, end };
    }

    if (/^["`[]./s.test(text)) {
      const close = text.at(-1)!;
      const value = text.slice(1, -1).replaceAll(close + close, close);

      return { lower: value.toLowerCase(), text: value, kind: "name", start, end };
    }

    return {
      lower: text.toLowerCase(),
      text,
      kind: WORD.test(text) ? "word" : "symbol",
      start,
      end,
    };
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
const enter = (level: Level, word: string, mode: ReadMode, keywords: ReadonlyArray<string>) => {
  const compares = /^distinct (?:not )?is\b/.test(keywords.join(" "));

  if (word === "select") Object.assign(level, { clause: "select", selects: true, joining: false });
  else if (word === "from" && level.selects && !compares)
    Object.assign(level, { clause: "from", joining: false });
  else if (endsFrom(word, mode, keywords))
    Object.assign(level, { clause: "other", joining: false });
  else if (level.clause === "from" && (word === "on" || word === "using"))
    Object.assign(level, { clause: "other", joining: true });
  else if (level.joining && word.endsWith("join") && fromSyntax(mode).has(word))
    Object.assign(level, { clause: "from", joining: false });
};

/** Each lexeme with its clause, telling keywords from the same words used as names. */
const withClauses = (lexemes: ReadonlyArray<Lexeme>, mode: ReadMode): ReadToken[] => {
  const levels: Level[] = [{ clause: "other", selects: false, joining: false }];
  const syntax = fromSyntax(mode);
  let before: Lexeme | undefined;

  /** The keywords just read, latest first; a name or a symbol empties it. */
  let keywords: ReadonlyArray<string> = [];

  return lexemes.map((lexeme) => {
    let level = levels.at(-1)!;

    // After a dot any word is a name, and after AS any but the SELECT of a view's definition.
    const keyword =
      lexeme.kind === "word" &&
      !isSymbol(before, ".") &&
      (keywords[0] !== "as" || (lexeme.lower === "select" && !level.selects));

    // A stored function's body is many statements.
    if (isSymbol(lexeme, ";"))
      levels.splice(0, levels.length, { clause: "other", selects: false, joining: false });
    else if (isSymbol(lexeme, "(") || isSymbol(lexeme, "[")) {
      const item =
        level.clause === "from" &&
        lexeme.lower === "(" &&
        !listsParts(keywords) &&
        (before?.kind === "symbol" || (before?.kind === "word" && syntax.has(before.lower)));

      levels.push({ clause: item ? "from" : "other", selects: false, joining: false });
    } else if ((isSymbol(lexeme, ")") || isSymbol(lexeme, "]")) && levels.length > 1) levels.pop();
    else if (isSymbol(lexeme, ",") && level.joining)
      Object.assign(level, { clause: "from", joining: false });
    else if (keyword) enter(level, lexeme.lower, mode, keywords);

    before = lexeme;
    keywords = keyword ? [lexeme.lower, ...keywords.slice(0, 2)] : [];
    level = levels.at(-1)!;

    return { ...lexeme, clause: level.clause };
  });
};

/** The statement's tokens, each with the clause it sits in; undefined when it can't be split. */
export const readTokens = (sql: string, mode: ReadMode): ReadonlyArray<ReadToken> | undefined => {
  try {
    return withClauses(
      mode.engine === "sqlite" ? sqliteLexemes(sql) : serverLexemes(sql, mode),
      mode
    );
  } catch {
    return undefined;
  }
};
