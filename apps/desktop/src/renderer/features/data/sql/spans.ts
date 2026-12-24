/**
 * What each character of a statement is to the server that runs it: code, a comment, a string or
 * a quoted name, by the engine's own rules (the Daemon's are `apps/daemon/src/data/guard.ts`).
 * Where server settings, or an unknown engine, leave more than one reading, only what every
 * reading agrees on counts as a comment or string; the rest is code (V-562).
 */
import type { DataEngine } from "@polaris/protocol";

export type SpanKind = "code" | "comment" | "string" | "name";

export interface SqlSpan {
  readonly kind: SpanKind;
  readonly start: number;
  /** Exclusive. */
  readonly end: number;
}

/** One way a server may read a statement; the settings are MySQL's. */
interface Reading {
  readonly engine: DataEngine;
  /** `sql_mode` without NO_BACKSLASH_ESCAPES. */
  readonly backslashes: boolean;
  /** `sql_mode` with ANSI_QUOTES. */
  readonly ansiQuotes: boolean;
  /** `/*! … *\/` runs, or is skipped when it names a newer version; servers differ on nesting. */
  readonly executable: "runs" | "nests" | "flat";
}

const PLAIN = { backslashes: false, ansiQuotes: false, executable: "flat" } as const;

const BOTH = [true, false];

const EXECUTABLE = ["runs", "nests", "flat"] as const;

const mysqlReadings = (sql: string): ReadonlyArray<Reading> => {
  const backslashes = sql.includes("\\") ? BOTH : [true];
  const ansiQuotes = sql.includes('"') ? BOTH : [false];
  const executables = /\/\*M?!/i.test(sql) ? EXECUTABLE : (["flat"] as const);

  return backslashes.flatMap((b) =>
    ansiQuotes.flatMap((a) =>
      executables.map(
        (executable) => ({ engine: "mysql", backslashes: b, ansiQuotes: a, executable }) as const
      )
    )
  );
};

/** Every way the server may read the statement; every engine's while `engine` is unknown. */
const readingsOf = (sql: string, engine: DataEngine | null): ReadonlyArray<Reading> => {
  if (engine === "mysql") return mysqlReadings(sql);

  return engine === null
    ? [{ engine: "postgres", ...PLAIN }, { engine: "sqlite", ...PLAIN }, ...mysqlReadings(sql)]
    : [{ engine, ...PLAIN }];
};

/** The end of the quoted text at `at`: a doubled quote stays inside it, a `\'` where they escape. */
const quoteEnd = (sql: string, at: number, close: string, escapes: boolean): number => {
  let i = at + 1;

  while (i < sql.length) {
    if (escapes && sql[i] === "\\") i += 2;
    else if (sql[i] !== close) i++;
    else if (close !== "]" && sql[i + 1] === close) i += 2;
    else return i + 1;
  }

  return sql.length;
};

/** The end of the block comment at `at`, which may hold others `depth` deep. */
const blockEnd = (sql: string, at: number, depth: number): number => {
  let open = 1;
  let i = at + 2;

  while (i < sql.length) {
    if (sql.startsWith("*/", i)) {
      open--;
      i += 2;

      if (open === 0) return i;
    } else if (open < depth && sql.startsWith("/*", i)) {
      open++;
      i += 2;
    } else i++;
  }

  return sql.length;
};

/** PostgreSQL ends a line comment at CR or LF; the others only at LF. */
const lineEnd = (sql: string, at: number, engine: DataEngine): number => {
  const end = sql.slice(at).search(engine === "postgres" ? /[\r\n]/ : /\n/);

  return end === -1 ? sql.length : at + end;
};

/** MySQL's `--` is two minus signs unless a blank, a control character or the end follows. */
const opensLineComment = (sql: string, at: number, engine: DataEngine): boolean => {
  if (engine === "mysql" && sql[at] === "#") return true;

  if (!sql.startsWith("--", at)) return false;
  const next = sql.charCodeAt(at + 2);

  return engine !== "mysql" || Number.isNaN(next) || next <= 0x20 || next === 0x7f;
};

const DOLLAR_TAG = /\$(?:[a-z_\u0080-\uffff][a-z0-9_\u0080-\uffff]*)?\$/iy;

const WORD = /[\w\u0080-\uffff][\w$\u0080-\uffff]*/y;

/** SQLite's `$name(…)` holds any character but a space, quotes included. */
const SQLITE_VARIABLE = /[$@#:](?:[\w$\u0080-\uffff]|::)+\([^\s)]*\)?/y;

const matchEnd = (pattern: RegExp, sql: string, at: number): number | null => {
  pattern.lastIndex = at;

  return pattern.test(sql) ? pattern.lastIndex : null;
};

type Piece = Omit<SqlSpan, "start">;

const lineComment = (sql: string, at: number, { engine }: Reading): Piece | null =>
  opensLineComment(sql, at, engine) ? { kind: "comment", end: lineEnd(sql, at, engine) } : null;

/** A block comment; a hint, which the server acts on, is code, and so is what `/*!` runs. */
const blockComment = (sql: string, at: number, reading: Reading): Piece | null => {
  if (!sql.startsWith("/*", at)) return null;
  const mysql = reading.engine === "mysql";
  const marker = mysql ? /^\/\*(?:M?!)/i.exec(sql.slice(at, at + 4))?.[0] : undefined;

  if (marker !== undefined && reading.executable === "runs")
    return { kind: "code", end: at + marker.length };

  const depth =
    reading.engine === "postgres"
      ? Infinity
      : reading.executable === "nests" && marker !== undefined
        ? 2
        : 1;

  return { kind: sql[at + 2] === "+" ? "code" : "comment", end: blockEnd(sql, at, depth) };
};

const quoted = (sql: string, at: number, reading: Reading): Piece | null => {
  const char = sql[at] ?? "";
  const { engine, backslashes, ansiQuotes } = reading;

  if (char === "'") return { kind: "string", end: quoteEnd(sql, at, char, backslashes) };

  if (char === '"')
    return engine === "mysql" && !ansiQuotes
      ? { kind: "string", end: quoteEnd(sql, at, char, backslashes) }
      : { kind: "name", end: quoteEnd(sql, at, char, false) };

  if (char === "`" && engine !== "postgres")
    return { kind: "name", end: quoteEnd(sql, at, char, false) };

  if (char === "[" && engine === "sqlite")
    return { kind: "name", end: quoteEnd(sql, at, "]", false) };

  return null;
};

const dollarQuoted = (sql: string, at: number, { engine }: Reading): Piece | null => {
  // A `$` right after a word, or another literal's tag, belongs to what is before it.
  if (engine !== "postgres" || /[\w$\u0080-\uffff]/.test(sql[at - 1] ?? "")) return null;
  const open = matchEnd(DOLLAR_TAG, sql, at);

  if (open === null) return null;
  const tag = sql.slice(at, open);
  const close = sql.indexOf(tag, open);

  return { kind: "string", end: close === -1 ? sql.length : close + tag.length };
};

/** A word whole, so a quote or `$` after it is read as what follows the word, else one character. */
const code = (sql: string, at: number, { engine }: Reading): Piece => ({
  kind: "code",
  end:
    (engine === "sqlite" ? matchEnd(SQLITE_VARIABLE, sql, at) : null) ??
    matchEnd(WORD, sql, at) ??
    at + 1,
});

const pieceAt = (sql: string, at: number, reading: Reading): Piece =>
  lineComment(sql, at, reading) ??
  blockComment(sql, at, reading) ??
  quoted(sql, at, reading) ??
  dollarQuoted(sql, at, reading) ??
  code(sql, at, reading);

/**
 * PostgreSQL reads backslashes only in `E'…'`, and in a literal that continues one: the next
 * after blanks and line comments that hold a newline.
 */
class EscapeStrings {
  private readonly postgres: boolean;
  private after: "none" | "prefix" | "string" | "newline" = "none";

  constructor(postgres: boolean) {
    this.postgres = postgres;
  }

  opens(sql: string, at: number): boolean {
    return sql[at] === "'" && (this.after === "prefix" || this.after === "newline");
  }

  /** Notes the piece just read; `escaped` when it was a literal that `opens` said escapes. */
  read(piece: Piece, text: string, escaped: boolean): void {
    if (!this.postgres) return;

    if (escaped) this.after = "string";
    else if (text === "e" || text === "E") this.after = "prefix";
    else if (this.after === "string" || this.after === "newline") this.gap(piece, text);
    else this.after = "none";
  }

  private gap(piece: Piece, text: string): void {
    if (text === "\n" || text === "\r") this.after = "newline";
    else if (!/^[ \t\f\v]$/.test(text) && !(piece.kind === "comment" && text.startsWith("--")))
      this.after = "none";
  }
}

const spansUnder = (sql: string, reading: Reading): ReadonlyArray<SqlSpan> => {
  const spans: Array<SqlSpan> = [];
  const strings = new EscapeStrings(reading.engine === "postgres");
  let executing = false;

  for (let at = 0; at < sql.length;) {
    const escaped = strings.opens(sql, at);
    const closes = executing && sql.startsWith("*/", at);

    const piece: Piece = escaped
      ? { kind: "string", end: quoteEnd(sql, at, "'", true) }
      : closes
        ? { kind: "code", end: at + 2 }
        : pieceAt(sql, at, reading);

    const text = sql.slice(at, piece.end);

    if (closes) executing = false;
    else if (/^\/\*M?!$/i.test(text)) executing = true;
    strings.read(piece, text, escaped);
    spans.push({ ...piece, start: at });
    at = piece.end;
  }

  return spans;
};

/** What two readings agree a character is: a string to one and a name to another is a name. */
const agreed = (a: SpanKind, b: SpanKind): SpanKind => {
  if (a === b) return a;
  const quotedByBoth = [a, b].every((kind) => kind === "string" || kind === "name");

  return quotedByBoth ? "name" : "code";
};

const kindsUnder = (sql: string, reading: Reading): ReadonlyArray<SpanKind> =>
  spansUnder(sql, reading).flatMap(({ kind, start, end }) =>
    Array.from({ length: end - start }, () => kind)
  );

/** The statement in runs that join back to it, each one kind. */
export const sqlSpans = (sql: string, engine: DataEngine | null): ReadonlyArray<SqlSpan> => {
  const [first = [], ...others] = readingsOf(sql, engine).map((r) => kindsUnder(sql, r));
  const spans: Array<SqlSpan> = [];

  first.forEach((kind, at) => {
    const settled = others.reduce<SpanKind>((so, kinds) => agreed(so, kinds[at] ?? "code"), kind);
    const last = spans.at(-1);

    if (last?.kind === settled) spans[spans.length - 1] = { ...last, end: at + 1 };
    else spans.push({ kind: settled, start: at, end: at + 1 });
  });

  return spans;
};

/** `sql` with the spans of `kinds` blanked to spaces: offsets and newlines kept. */
const blank = (sql: string, spans: ReadonlyArray<SqlSpan>, kinds: ReadonlyArray<SpanKind>) =>
  spans
    .map(({ kind, start, end }) => {
      const text = sql.slice(start, end);

      return kinds.includes(kind) ? text.replace(/[^\n]/g, " ") : text;
    })
    .join("");

/**
 * SQL with its strings and comments blanked, so keyword and name searches never match inside them.
 * Quoted names stay, and so does what a server may run.
 */
export const maskLiterals = (sql: string, engine: DataEngine | null = null): string =>
  blank(sql, sqlSpans(sql, engine), ["comment", "string"]);

/** The bare code of each way the server may read the statement: quoted names too, unless kept. */
export const codeReadings = (
  sql: string,
  engine: DataEngine | null,
  names: "blanked" | "kept" = "blanked"
): ReadonlyArray<string> =>
  readingsOf(sql, engine).map((reading) =>
    blank(
      sql,
      spansUnder(sql, reading),
      names === "kept" ? ["comment", "string"] : ["comment", "string", "name"]
    )
  );
