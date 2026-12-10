import { expect, test } from "bun:test";
import { Predicate } from "effect";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { loadModule, parseSync, type FuncCall, type Node, type ParseResult } from "libpg-query";
import { functionCalls, guardSql, type LexicalMode } from "./guard.ts";

await loadModule();

const PG_MODE: LexicalMode = { engine: "postgres", standardConformingStrings: true };

const PG_DENIED =
  /^(?:dblink|postgres_fdw|lo_|pg_file_|pg_read_.*file|pg_ls_|pg_stat_file$|pg_terminate_backend$|pg_cancel_backend$|pg_reload_conf$|pg_rotate_logfile$|pg_notify$|pg_(?:try_)?advisory_|set_config$|txid_current|pg_current_xact_id|pg_sleep_|.*_to_xml)/i;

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
  const hasDenied = realCalls.some((call) => PG_DENIED.test(call.name));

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

const safeFunc = gen.constantFrom("lower", "upper", "coalesce", "pg_backend_pid", "pg_sleep");

const deniedFunc = gen.constantFrom(
  "pg_terminate_backend",
  "pg_cancel_backend",
  "pg_notify",
  "set_config",
  "pg_advisory_lock",
  "lo_export",
  "dblink_exec",
  "pg_read_binary_file",
  "query_to_xml",
  "pg_sleep_for"
);

const gap = gen.constantFrom("", " ", " /* c */ ", " /* outer /* ; */ inner */ ", " -- note\n");

const safeLiteral = gen.oneOf(
  gen.constantFrom("1", "'a'", "'a;b'", "'a''b'", "'\\'", "E'a\\'b'", "E'a\\\\'", "$$;$$"),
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

const expr = gen.oneOf(safeLiteral, callExpr);

const tail = gen.constantFrom(
  "",
  ";",
  "; -- end",
  "; /* trailing */",
  "; SELECT 2",
  "; SELECT pg_terminate_backend(1)",
  ";;"
);

const sqlGen = gen.tuple(gap, expr, gap, tail).map(([c1, e, c2, t]) => `${c1}SELECT ${e}${c2}${t}`);

propTest(
  "Postgres guardSql agrees with libpg-query on statement count and function calls",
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

// Known lexer bugs vs real Postgres (libpg-query); pinned as test.failing until fixed.

test.failing("known bug: pg-non-ascii-e-string", () => {
  assertPgGuardAgrees("SELECT \u00e9E'\\'; SELECT pg_terminate_backend(1) -- '");
});

test.failing("known bug: pg-backtick-treated-as-quote", () => {
  assertPgGuardAgrees("SELECT `1; SELECT pg_terminate_backend(1) -- `");
});

test.failing("known bug: pg-non-ascii-dollar-tag", () => {
  assertPgGuardAgrees("SELECT $é$'$é$; SELECT pg_terminate_backend(1) -- '");
});

test.failing("known bug: pg-cr-line-comment", () => {
  assertPgGuardAgrees("SELECT 1 -- a\r; SELECT pg_terminate_backend(1)");
});
