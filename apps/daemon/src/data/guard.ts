/** SQL boundary from the verified ENG-644 matrix; the database still enforces read-only. */
import { DataError } from "@polaris/protocol";

export interface LexicalMode {
  readonly engine: "postgres" | "mysql";
  readonly sqlMode?: string | null;
  /** MySQL's version as one number, 80046 for 8.0.46; absent when it isn't known. */
  readonly version?: number | undefined;
  readonly foldTableNames?: boolean;
  readonly standardConformingStrings?: boolean;
}

const refuse = (rule: string): never => {
  throw new DataError({
    code: "E-DATA-READ-ONLY",
    message: "This statement cannot run through the read-only Query path.",
    fix: rule,
  });
};

function quoteEnd(sql: string, start: number, quote: string, escapes: boolean): number {
  let i = start + 1;

  while (i < sql.length) {
    if (escapes && sql[i] === "\\") {
      i += 2;
      continue;
    }

    if (sql[i] !== quote) {
      i++;
      continue;
    }

    if (sql[i + 1] === quote) {
      i += 2;
      continue;
    }

    return i + 1;
  }

  return refuse("Close the quoted SQL value or identifier.");
}

function commentEnd(sql: string, start: number, nested: boolean): number {
  let depth = 1;
  let i = start + 2;

  while (i < sql.length && depth > 0) {
    const pair = sql.slice(i, i + 2);

    if (nested && pair === "/*") {
      depth++;
      i += 2;
    } else if (pair === "*/") {
      depth--;
      i += 2;
    } else i++;
  }

  if (depth) refuse("Close the SQL block comment.");

  return i;
}

/** PostgreSQL's ident_cont: any non-ASCII code unit continues an identifier, as in scan.l. */
const PG_IDENT_CONT = /[a-z0-9_$\u0080-\uffff]/i;

const PG_DOLLAR_TAG = /^\$(?:[a-z_\u0080-\uffff][a-z0-9_\u0080-\uffff]*)?\$/i;

/** ASCII whitespace: both servers lex Unicode spaces such as U+00A0 as identifier characters. */
const SPACE = /[ \t\n\r\f\v]/;

/** Skips whitespace and comments after a literal, noting a newline and any block comment. */
function pgGap(sql: string, start: number) {
  let j = start;
  let newline = false;
  let block = false;

  while (j < sql.length) {
    if (sql.startsWith("--", j)) {
      j = lineCommentEnd(sql, j, true);
      newline = true;
    } else if (sql.startsWith("/*", j)) {
      j = commentEnd(sql, j, true);
      block = true;
    } else if (SPACE.test(sql[j]!)) {
      newline ||= sql[j] === "\n" || sql[j] === "\r";
      j++;
    } else break;
  }

  return { next: j, continues: newline && !block };
}

/** A Postgres literal continues across whitespace holding a newline (scan.l quotecontinue). */
function pgStringEnd(sql: string, i: number, escapes: boolean): number {
  let end = quoteEnd(sql, i, "'", escapes);

  for (;;) {
    const { next, continues } = pgGap(sql, end);

    if (sql[next] !== "'") return end;

    if (!continues) {
      if (escapes) refuse("Join adjacent escape-string literals into one literal.");

      return end;
    }

    end = quoteEnd(sql, next, "'", escapes);
  }
}

function literalEnd(sql: string, i: number, mode: LexicalMode): number | null {
  const quote = sql[i]!;
  const pg = mode.engine === "postgres";

  if ((pg ? ["'", '"'] : ["'", '"', "`"]).includes(quote)) {
    const modes = new Set((mode.sqlMode ?? "").split(","));
    const pgEscapes = /[eE]/.test(sql[i - 1] ?? "") && !PG_IDENT_CONT.test(sql[i - 2] ?? "");

    const escapes = pg
      ? quote === "'" && (pgEscapes || mode.standardConformingStrings === false)
      : !modes.has("NO_BACKSLASH_ESCAPES") &&
        quote !== "`" &&
        !(quote === '"' && modes.has("ANSI_QUOTES"));

    return pg && quote === "'" ? pgStringEnd(sql, i, escapes) : quoteEnd(sql, i, quote, escapes);
  }

  if (!pg || quote !== "$" || PG_IDENT_CONT.test(sql[i - 1] ?? "")) return null;
  const delimiter = sql.slice(i).match(PG_DOLLAR_TAG)?.[0];

  if (!delimiter) return null;
  const end = sql.indexOf(delimiter, i + delimiter.length);

  if (end < 0) refuse("Close the PostgreSQL dollar-quoted value.");

  return end + delimiter.length;
}

/** PostgreSQL ends a line comment at CR or LF; MySQL only at LF. */
function lineCommentEnd(sql: string, start: number, pg: boolean) {
  const end = sql.slice(start).search(pg ? /[\r\n]/ : /\n/);

  return end < 0 ? sql.length : start + end + 1;
}

export interface Token {
  end: number;
  token?: string;
  identifier?: string;
}

/** MySQL's sql_lex.cc: `--` opens a comment before a space or control character, or at the end. */
const mysqlDashComment = (next: string | undefined) => {
  const code = next?.charCodeAt(0) ?? 0;

  return code <= 0x20 || code === 0x7f;
};

function hasControl(sql: string) {
  for (let i = 0; i < sql.length; i++) {
    const code = sql.charCodeAt(i);

    if ((code < 0x20 && !"\t\n\v\f\r".includes(sql[i]!)) || code === 0x7f) return true;
  }

  return false;
}

const PG_WORD = /^[a-z_\u{80}-\u{10ffff}][a-z0-9_$\u{80}-\u{10ffff}]*/iu;

/** MySQL identifiers may start with `$` or digits, but not consist of digits alone. */
const MYSQL_WORD =
  /^(?:[a-z_$\u{80}-\u{10ffff}]|[0-9]+[a-z_$\u{80}-\u{10ffff}])[a-z0-9_$\u{80}-\u{10ffff}]*/iu;

/** PostgreSQL cuts a longer identifier to 63 bytes (NAMEDATALEN - 1), at a character boundary. */
const serverIdentifier = (name: string, pg: boolean) => {
  if (!pg) return name;
  let bytes = 0;
  let end = 0;

  for (const char of name) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;

    if (bytes > 63) return name.slice(0, end);
    end += char.length;
  }

  return name;
};

const DIGIT = /[0-9]/;

const MYSQL_IDENT_CHAR = /[a-z0-9_$\u0080-￿]/i;

/** Length of an exponent (`e5`, `E+5`) at i, or 0 when there is none. */
function exponentLength(sql: string, i: number) {
  if (sql[i] !== "e" && sql[i] !== "E") return 0;
  const sign = sql[i + 1] === "+" || sql[i + 1] === "-" ? 1 : 0;
  let j = i + 1 + sign;

  if (!DIGIT.test(sql[j] ?? "")) return 0;

  while (DIGIT.test(sql[j] ?? "")) j++;

  return j - i;
}

/**
 * End of a MySQL number at i, as sql_lex.cc ends it: an identifier after it starts a new token.
 * Right after a `.` separator MySQL reads an identifier, so `db.5e1` stays a name.
 */
function mysqlNumberEnd(sql: string, i: number): number | null {
  let j = i;
  const point = sql[i] === "." && DIGIT.test(sql[i + 1] ?? "");

  if (sql[i - 1] === "." || (point && MYSQL_IDENT_CHAR.test(sql[i - 1] ?? ""))) return null;

  if (!point && !DIGIT.test(sql[i] ?? "")) return null;

  while (DIGIT.test(sql[j] ?? "")) j++;
  const exponent = exponentLength(sql, j);

  if (!point && exponent) return j + exponent;

  if (!point && MYSQL_IDENT_CHAR.test(sql[j] ?? "")) return null;

  if (!point && sql[j] !== ".") return j;

  j++;

  while (DIGIT.test(sql[j] ?? "")) j++;

  return j + exponentLength(sql, j);
}

export function tokenAt(sql: string, i: number, mode: LexicalMode): Token {
  const pg = mode.engine === "postgres";

  if (SPACE.test(sql[i]!)) return { end: i + 1 };
  const pair = sql.slice(i, i + 2);

  if (pair === "/*") return { end: commentEnd(sql, i, pg) };
  const line = pair === "--" && (pg || mysqlDashComment(sql[i + 2]));

  if (line || (!pg && sql[i] === "#")) return { end: lineCommentEnd(sql, i, pg) };

  const literal = literalEnd(sql, i, mode);

  if (literal !== null) {
    const quote = sql[i]!;

    const identifier =
      (pg && quote === '"') ||
      (!pg && (quote === "`" || (quote === '"' && mode.sqlMode?.includes("ANSI_QUOTES"))));

    const result: Token = { end: literal, token: "literal" };

    if (identifier)
      result.identifier = serverIdentifier(
        sql.slice(i + 1, literal - 1).replaceAll(quote + quote, quote),
        pg
      );

    return result;
  }

  const number = pg ? null : mysqlNumberEnd(sql, i);

  if (number !== null) return { end: number, token: sql.slice(i, number) };

  const word = sql.slice(i).match(pg ? PG_WORD : MYSQL_WORD)?.[0];

  const result: Token = { end: i + (word?.length ?? 1), token: word?.toUpperCase() ?? sql[i]! };

  if (word)
    result.identifier = serverIdentifier(
      word.replace(/[A-Z]/g, (char) => char.toLowerCase()),
      pg
    );

  return result;
}

/** Returns SQL without its optional terminator, for safe nesting in a capped query. */
function mysqlRawGuard(sql: string, mode: LexicalMode) {
  if (/\/\*!|\/\*\+|\/\*[mM]!/.test(sql))
    refuse("Remove executable comments and optimizer hints (/*! and /*+).");

  if (/OUTFILE|DUMPFILE|LOAD_FILE/i.test(sql))
    refuse("Remove OUTFILE, DUMPFILE and LOAD_FILE, including from comments and literals.");

  if (mode.sqlMode == null && /[\\"]/.test(sql))
    refuse("SQL mode is unavailable; remove backslashes and double quotes or reconnect.");
}

function singleStatement(sql: string, mode: LexicalMode) {
  let i = 0;
  let terminator: number | undefined;
  let keyword = "";

  while (i < sql.length) {
    const next = tokenAt(sql, i, mode);

    if (next.token !== undefined) {
      if (terminator !== undefined)
        refuse("Use exactly one SQL statement with at most one trailing semicolon.");

      if (next.token === ";") terminator = i;
      else if (!keyword && next.token !== "(") keyword = next.token;
    }

    i = next.end;
  }

  return { terminator, keyword };
}

/** MySQL's recorded matrix lets FOR UPDATE reach the server, which refuses it in a read. */
const ROW_LOCKS = {
  postgres: [
    ["FOR", "SHARE"],
    ["FOR", "UPDATE"],
    ["FOR", "KEY", "SHARE"],
    ["FOR", "NO", "KEY", "UPDATE"],
  ],
  mysql: [
    ["FOR", "SHARE"],
    ["IN", "SHARE", "MODE"],
  ],
};

/** Matches the clause on whole tokens; a token that only ends in FOR counts too, failing closed. */
function hasRowLock(sql: string, mode: LexicalMode) {
  const tokens = sqlTokens(sql, mode).map((t) => t.token ?? "");

  return tokens.some((_, i) =>
    ROW_LOCKS[mode.engine].some((clause) =>
      clause.every((word, k) => {
        const token = tokens[i + k] ?? "";

        return k === 0 && word === "FOR" ? token.endsWith("FOR") : token === word;
      })
    )
  );
}

export function guardSql(sql: string, mode: LexicalMode, write = false) {
  if (hasControl(sql))
    refuse("Remove control characters other than tab, newline and carriage return.");

  if (mode.engine === "mysql") mysqlRawGuard(sql, mode);
  const { terminator, keyword } = singleStatement(sql, mode);
  guardFunctionCalls(sql, mode);

  if (!write && hasRowLock(sql, mode))
    refuse("Remove row-locking clauses (FOR SHARE, FOR UPDATE) from read-only Queries.");

  if (!keyword) refuse("Supply one SQL statement.");

  if (
    !write &&
    mode.engine === "mysql" &&
    !["SELECT", "WITH", "TABLE", "VALUES", "SHOW", "DESCRIBE", "DESC", "EXPLAIN"].includes(keyword)
  )
    refuse(
      "MySQL read-only Queries must start with SELECT, WITH, TABLE, VALUES, SHOW, DESCRIBE or EXPLAIN."
    );

  return { sql: terminator === undefined ? sql : sql.slice(0, terminator), keyword };
}

export function sqlTokens(sql: string, mode: LexicalMode): Token[] {
  const tokens: Token[] = [];

  for (let i = 0; i < sql.length;) {
    const next = tokenAt(sql, i, mode);

    if (next.token !== undefined) tokens.push(next);
    i = next.end;
  }

  return tokens;
}

export function functionCalls(sql: string, mode: LexicalMode) {
  const tokens = sqlTokens(sql, mode);
  const calls: Array<{ name: string; schema?: string }> = [];

  for (let i = 0; i < tokens.length; i++) {
    const name = tokens[i]?.identifier;

    if (name === undefined || tokens[i + 1]?.token !== "(") continue;
    const schema = tokens[i - 1]?.token === "." ? tokens[i - 2]?.identifier : undefined;
    calls.push(schema === undefined ? { name } : { name, schema });
  }

  return calls;
}

/**
 * Postgres `(expr).name` and `alias.name` call name(expr) when no field matches (ParseFuncOrColumn),
 * so every identifier after a dot that isn't itself followed by `(` may be a call.
 */
export function attributeNames(sql: string, mode: LexicalMode) {
  if (mode.engine !== "postgres") return [];
  const tokens = sqlTokens(sql, mode);
  const names = new Set<string>();

  for (let i = 1; i < tokens.length; i++) {
    const name = tokens[i]?.identifier;

    if (name !== undefined && tokens[i - 1]?.token === "." && tokens[i + 1]?.token !== "(")
      names.add(name);
  }

  return [...names];
}

const DENIED = {
  postgres:
    /^(?:dblink|postgres_fdw|lo_|pg_file_|pg_read_.*file|pg_ls_|pg_stat_file$|pg_terminate_backend$|pg_cancel_backend$|pg_reload_conf$|pg_rotate_logfile$|pg_notify$|pg_(?:try_)?advisory_|set_config$|txid_current|pg_current_xact_id|pg_sleep(?:$|_)|.*_to_xml|ts_stat$|ts_rewrite$|xpath_table$|crosstab|connectby$|pg_logical_emit_message$|setval$|pg_switch_wal$|pg_backup_|pg_start_backup$|pg_stop_backup$|pg_create_restore_point$|pg_promote$|pg_wal_replay_|pg_stat_reset|pg_.*replication_slot|pg_replication_origin_|pg_export_snapshot$|pg_log_backend_memory_contexts$)/i,
  mysql:
    /^(?:get_lock$|release_.*lock(?:s)?$|is_.*_lock$|benchmark$|sleep$|.*_pos_wait$|wait_for_executed_gtid_set$|wait_until_sql_thread_after_gtids$)/i,
};

/** MySQL folds accents in function names (utf8mb3_general_ci), so a JS name check can't see them. */
const nonAscii = (name: string) =>
  Array.from({ length: name.length }, (_, i) => name.charCodeAt(i)).some((code) => code > 0x7f);

export const deniedFunction = (name: string, mode: LexicalMode) => DENIED[mode.engine].test(name);

/** Also used by execute: a write approval cannot authorize out-of-transaction effects. */
export function guardFunctionCalls(sql: string, mode: LexicalMode) {
  const tokens = sqlTokens(sql, mode);

  if (tokens.some((t, i) => t.token === "U" && tokens[i + 1]?.token === "&"))
    refuse("Use ordinary quoted identifiers instead of Unicode-escaped identifiers.");

  if (
    mode.engine === "mysql" &&
    tokens.some((t, i) => t.token === ":" && tokens[i + 1]?.token === "=")
  )
    refuse("Remove user-variable assignments from Data statements.");

  const calls = functionCalls(sql, mode);

  if (mode.engine === "mysql" && calls.some((call) => nonAscii(call.name)))
    refuse("Spell MySQL function names in ASCII.");

  if (calls.some((call) => deniedFunction(call.name, mode)))
    refuse(
      "Use a SELECT-only database user and remove functions with external or session effects."
    );
}
