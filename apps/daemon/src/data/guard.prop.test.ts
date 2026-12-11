import { expect, test } from "bun:test";
import { Predicate } from "effect";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { loadModule, parseSync, type FuncCall, type Node, type ParseResult } from "libpg-query";
import { functionCalls, guardSql, type LexicalMode } from "./guard.ts";

await loadModule();

const PG_MODE: LexicalMode = { engine: "postgres", standardConformingStrings: true };

/** Hand-picked Postgres functions with effects outside a read-only transaction, by category. */
const PG_DANGEROUS = [
  "pg_terminate_backend",
  "pg_cancel_backend",
  "pg_reload_conf",
  "pg_rotate_logfile",
  "pg_notify",
  "set_config",
  "pg_advisory_lock",
  "pg_try_advisory_xact_lock",
  "lo_import",
  "lo_export",
  "lo_unlink",
  "dblink",
  "dblink_exec",
  "pg_read_file",
  "pg_read_binary_file",
  "pg_ls_dir",
  "pg_stat_file",
  "pg_file_write",
  "txid_current",
  "pg_current_xact_id",
  "pg_sleep",
  "pg_sleep_for",
  "pg_sleep_until",
  "pg_logical_emit_message",
  "ts_stat",
  "ts_rewrite",
  "query_to_xml",
  "table_to_xml",
];

const PG_DANGEROUS_SET = new Set(PG_DANGEROUS);

interface PgFunc {
  readonly name: string;
  readonly schema?: string;
}

function readFuncCall(call: FuncCall): PgFunc | undefined {
  const names = (call.funcname ?? [])
    .map((part) => ("String" in part ? part.String.sval : undefined))
    .filter((s): s is string => s !== undefined);

  const name = names.at(-1);

  if (name === undefined) return undefined;
  const schema = names.length >= 2 ? names.at(-2) : undefined;

  return schema === undefined ? { name } : { name, schema };
}

interface AstNodeLike {
  readonly FuncCall?: FuncCall;
}

type AstTree = Node | AstNodeLike | ReadonlyArray<AstTree>;

function walkAst(value: AstTree, out: Array<PgFunc>): void {
  if (Array.isArray(value)) {
    for (const item of value)
      if (Predicate.isObject(item) || Array.isArray(item)) walkAst(item, out);

    return;
  }

  if ("FuncCall" in value && Predicate.isObject(value.FuncCall)) {
    const found = readFuncCall(value.FuncCall);

    if (found !== undefined) out.push(found);
  }

  for (const child of Object.values(value)) {
    if (Predicate.isObject(child) || Array.isArray(child)) walkAst(child, out);
  }
}

function pgFuncCalls(ast: ParseResult): Array<PgFunc> {
  const out: Array<PgFunc> = [];

  for (const raw of ast.stmts ?? []) {
    const stmt: Node | undefined = raw.stmt;

    if (stmt !== undefined) walkAst(stmt, out);
  }

  return out;
}

function tryParsePg(sql: string): ParseResult | null {
  try {
    return parseSync(sql);
  } catch {
    return null;
  }
}

function assertPgGuardAgrees(sql: string, mode: LexicalMode = PG_MODE) {
  const ast = tryParsePg(sql);

  if (ast === null) return;

  const stmts = (ast.stmts ?? []).length;
  const realCalls = pgFuncCalls(ast);
  const hasDenied = realCalls.some((call) => PG_DANGEROUS_SET.has(call.name.toLowerCase()));

  let accepted: ReturnType<typeof guardSql> | null = null;

  try {
    accepted = guardSql(sql, mode);
  } catch {
    accepted = null;
  }

  if (accepted !== null) {
    expect(stmts, "single-statement-according-to-postgres").toBe(1);
    expect(hasDenied, "no-denied-function-in-postgres-ast").toBe(false);

    const guardNames = new Set(functionCalls(sql, mode).map((c) => c.name.toLowerCase()));

    for (const call of realCalls)
      expect(guardNames.has(call.name.toLowerCase()), `function-seen:${call.name}`).toBe(true);

    const stripped = tryParsePg(accepted.sql);
    expect((stripped?.stmts ?? []).length, "stripped-sql-still-single-statement").toBe(1);
  }
}

const safeFunc = gen.constantFrom("lower", "upper", "coalesce", "pg_backend_pid", "now");

const deniedFunc = gen.constantFrom(...PG_DANGEROUS);

const gap = gen.constantFrom("", " ", " /* c */ ", " /* outer /* ; */ inner */ ", " -- note\n");

const safeLiteral = gen.oneOf(
  gen.constantFrom("1", "'a'", "'a;b'", "'a''b'", "'\\'", "E'a\\'b'", "E'a\\\\'", "$$;$$"),
  gen
    .tuple(gen.constantFrom("'a'", "E'a'", "e'a'"), gen.constantFrom("\n", " -- c\n", "\r\n\t"))
    .map(([first, gap]) => `${first}${gap}${first.startsWith("'") ? "'b''c'" : "'\\''"}`),
  gen
    .tuple(gen.constantFrom("$$", "$t$", "$tag_1$"), gen.constantFrom("a", "'", ";", "/*"))
    .map(([tag, body]) => `${tag}${body}${tag}`),
  gen
    .tuple(gen.constantFrom("'", "E'", "e'"), gen.constantFrom("a", "''", ";", "pg_notify(1)"))
    .map(([open, body]) => `${open}${body}'`)
);

const callExpr = gen.oneOf(
  gen.tuple(safeFunc, gap).map(([fn, g]) => `${fn}${g}('x')`),
  gen.tuple(deniedFunc, gap).map(([fn, g]) => `${fn}${g}(1)`),
  gen.tuple(deniedFunc, gap).map(([fn, g]) => `pg_catalog."${fn}"${g}(1)`),
  gen.tuple(safeFunc, deniedFunc, gap).map(([outer, inner, g]) => `${outer}(${inner}${g}(1))`)
);

/** A continued literal keeps the first segment's escape mode, so `\'` may or may not end it. */
const continuedCall = gen
  .tuple(
    gen.constantFrom("'a'", "E'a'", "e'a'"),
    gen.constantFrom("\n", " -- c\n", "\r", " ", " /* c */\n"),
    deniedFunc
  )
  .map(([first, gap, fn]) => `${first}${gap}'\\'' , ${fn}(1) --'\n`);

const expr = gen.oneOf(safeLiteral, callExpr, continuedCall);

const tail = gen.constantFrom(
  "",
  ";",
  "; -- end",
  "; /* trailing */",
  "; SELECT 2",
  "; SELECT pg_terminate_backend(1)",
  ";;"
);

const pgHead = gen.constantFrom(
  "SELECT {}",
  "VALUES ({})",
  "WITH q AS (SELECT {}) SELECT 1",
  "EXPLAIN SELECT {}",
  "UPDATE t SET a = {}",
  "DELETE FROM t WHERE a = {}",
  "INSERT INTO t VALUES ({})"
);

const sqlGen = gen
  .tuple(gap, pgHead, expr, gap, tail)
  .map(([c1, head, e, c2, t]) => `${c1}${head.replace("{}", () => e)}${c2}${t}`);

propTest(
  "Postgres guardSql agrees with libpg-query on statement count and function calls, any statement kind",
  property(sqlGen, (sql) => {
    assertPgGuardAgrees(sql);
  })
);

propTest(
  "Postgres guardSql accepts valid single-statement safe queries and strips only outer terminator",
  property(
    gap,
    safeLiteral,
    safeFunc,
    gen.constantFrom("", ";", "; -- tail"),
    (g, lit, fn, end) => {
      const sql = `${g}SELECT ${fn}(${lit})${end}`;
      const ast = tryParsePg(sql);
      expect((ast?.stmts ?? []).length, "valid-single-statement").toBe(1);

      const out = guardSql(sql, PG_MODE);
      expect(out.keyword, "keyword-is-select").toBe("SELECT");
      expect((tryParsePg(out.sql)?.stmts ?? []).length, "nested-sql-is-valid").toBe(1);

      const seen = functionCalls(sql, PG_MODE).map((c) => c.name);
      expect(seen, "safe-function-detected").toEqual([fn]);
    }
  )
);

// Regressions for lexer gaps vs real Postgres (libpg-query), ENG-1454.

test("pg-non-ascii-e-string", () => {
  assertPgGuardAgrees("SELECT \u00e9E'\\'; SELECT pg_terminate_backend(1) -- '");
});

test("pg-backtick-treated-as-quote", () => {
  assertPgGuardAgrees("SELECT `1; SELECT pg_terminate_backend(1) -- `");
});

test("pg-non-ascii-dollar-tag", () => {
  assertPgGuardAgrees("SELECT $é$'$é$; SELECT pg_terminate_backend(1) -- '");
});

test("pg-cr-line-comment", () => {
  assertPgGuardAgrees("SELECT 1 -- a\r; SELECT pg_terminate_backend(1)");
});

test("pg-e-string-continuation", () => {
  for (const call of ["pg_read_file($$/etc/passwd$$)", "set_config('a', 'b', false)"])
    assertPgGuardAgrees(`SELECT E'a'\n'\\'' , ${call} --'`);
});

test("pg-functions-running-sql-text", () => {
  for (const sql of [
    "SELECT word FROM ts_stat('SELECT to_tsvector(''simple'', pg_read_file(''/etc/passwd''))')",
    "SELECT ts_rewrite('a'::tsquery, 'SELECT pg_sleep(1)::text::tsquery, ''b''::tsquery')",
  ])
    assertPgGuardAgrees(sql);
});

// libpg-query only parses with standard_conforming_strings on, and has no MySQL dialect:
// these cases carry their truth by construction instead.

interface Dialect {
  readonly mode: LexicalMode;
  readonly literals: ReadonlyArray<string>;
  readonly gaps: ReadonlyArray<string>;
  readonly safe: ReadonlyArray<string>;
  readonly denied: ReadonlyArray<string>;
  readonly reads: ReadonlyArray<string>;
}

const MYSQL_GAPS = ["", " ", " /* a; */ ", " -- n;\n", " # n; '\n"];

const MYSQL_DENIED = ["sleep", "benchmark", "get_lock", "release_lock", "is_free_lock"];

const MYSQL_SAFE = ["lower", "upper", "concat", "now"];

const MYSQL_READS = [
  "SELECT {}",
  "VALUES ROW({})",
  "WITH q AS (SELECT {}) SELECT 1",
  "EXPLAIN SELECT {}",
];

const mysql = (sqlMode: string, literals: ReadonlyArray<string>): Dialect => ({
  mode: { engine: "mysql", sqlMode },
  literals: ["1", "'a;b'", "'x''y'", "`c;d`", "'sleep(1)'", ...literals],
  gaps: MYSQL_GAPS,
  safe: MYSQL_SAFE,
  denied: MYSQL_DENIED,
  reads: MYSQL_READS,
});

const DIALECTS: ReadonlyArray<Dialect> = [
  {
    mode: { engine: "postgres", standardConformingStrings: false },
    literals: ["'a\\'b;'", "'\\\\'", "'x''y'", "E'\\';'", "$$;'$$", "'pg_notify(1)'"],
    gaps: ["", " ", " /* a; */ ", " /* o /* ; */ i */ ", " -- n;\r", " -- n; '\n"],
    safe: ["lower", "upper", "coalesce"],
    denied: PG_DANGEROUS,
    reads: ["SELECT {}", "VALUES ({})", "WITH q AS (SELECT {}) SELECT 1", "EXPLAIN SELECT {}"],
  },
  mysql("", ["'a\\'b;'", '"x;y"']),
  mysql("NO_BACKSLASH_ESCAPES", ["'c:\\'", '"x;y"']),
  mysql("ANSI_QUOTES", ['"c;d"', "'a\\'b;'"]),
];

const WRITES = ["UPDATE t SET a = {}", "DELETE FROM t WHERE a = {}", "INSERT INTO t VALUES ({})"];

const QUIET_TAILS = ["", ";", "; -- end", "; /* t */"];

const constructedCase = gen.constantFrom(...DIALECTS).flatMap((d) =>
  gen.record({
    dialect: gen.constant(d),
    head: gen.constantFrom(...d.reads, ...WRITES),
    write: gen.bool(),
    expr: gen.oneOf(
      gen.constantFrom(...d.literals).map((sql) => ({ sql, call: undefined, denied: false })),
      gen.constantFrom(...d.safe).map((call) => ({ sql: `${call}(1)`, call, denied: false })),
      gen.constantFrom(...d.denied).map((call) => ({ sql: `${call}(1)`, call, denied: true }))
    ),
    gap: gen.constantFrom(...d.gaps),
    tail: gen.oneOf(
      gen.constantFrom(...QUIET_TAILS).map((sql) => ({ sql, extra: false })),
      gen
        .constantFrom("; SELECT 2", ";;", `; SELECT ${d.denied[0]}(1)`)
        .map((sql) => ({ sql, extra: true }))
    ),
  })
);

propTest(
  "guardSql refuses exactly the extra statements, denied calls and MySQL read-path writes",
  property(constructedCase, ({ dialect, head, write, expr, gap, tail }) => {
    const sql = `${head.replace("{}", () => expr.sql)}${gap}${tail.sql}`;
    const mysqlWrite = dialect.mode.engine === "mysql" && !write && WRITES.includes(head);
    const shouldRefuse = expr.denied || tail.extra || mysqlWrite;
    let out: ReturnType<typeof guardSql> | undefined;

    try {
      out = guardSql(sql, dialect.mode, write);
    } catch {
      out = undefined;
    }

    expect(out === undefined, `refused:${sql}`).toBe(shouldRefuse);

    if (out === undefined) return;

    if (expr.call !== undefined)
      expect(functionCalls(sql, dialect.mode).map((c) => c.name)).toContain(expr.call);

    if (tail.sql.startsWith(";"))
      expect(out.sql, "terminator-stripped").toBe(sql.slice(0, -tail.sql.length));
  })
);
