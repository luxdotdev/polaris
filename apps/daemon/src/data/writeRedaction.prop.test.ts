import { expect, test } from "bun:test";
import { DataSource, type DataValue } from "@polaris/protocol";
import { Predicate, Redacted } from "effect";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import {
  loadModule,
  parseSync,
  type InsertStmt,
  type Node,
  type ParamRef,
  type UpdateStmt,
} from "libpg-query";
import type { LexicalMode } from "./guard.ts";
import { credentialColumn, writeParams } from "./writeRedaction.ts";
import { writePlan } from "./writeSql.ts";

await loadModule();

const makeSource = (engine: "postgres" | "mysql") =>
  new DataSource({
    id: "s",
    name: "app",
    engine,
    host: "localhost",
    port: 5432,
    database: "app",
    locality: "local",
    foundIn: { kind: "manual" },
    access: "read",
    writes: "ask",
    label: { text: "", colour: "none" },
  });

const PG_SOURCE = makeSource("postgres");

const PG_MODE: LexicalMode = { engine: "postgres", standardConformingStrings: true };

interface AstParamNode {
  readonly ParamRef?: ParamRef;
}

type AstTree = Node | AstParamNode | ReadonlyArray<AstTree>;

function collectParamIndexes(value: AstTree, out: Set<number>): void {
  if (Array.isArray(value)) {
    for (const item of value)
      if (Predicate.isObject(item) || Array.isArray(item)) collectParamIndexes(item, out);

    return;
  }

  if ("ParamRef" in value && Predicate.isObject(value.ParamRef)) {
    // SAFETY: `libpg-query` AST nodes under key `ParamRef` match `@pgsql/types`'s `ParamRef`.
    const ref = value.ParamRef as ParamRef;

    if (ref.number !== undefined) out.add(ref.number - 1);
  }

  for (const child of Object.values(value)) {
    if (Predicate.isObject(child) || Array.isArray(child)) collectParamIndexes(child, out);
  }
}

function valueNodeForTarget(val: Node | undefined): Node | undefined {
  if (val === undefined || !("MultiAssignRef" in val)) return val;
  const { colno, source } = val.MultiAssignRef;

  if (colno === undefined || source === undefined || !("RowExpr" in source)) return val;

  return source.RowExpr.args?.[colno - 1] ?? val;
}

function updateSensitiveParams(stmt: UpdateStmt, out: Set<number>): void {
  for (const entry of stmt.targetList ?? []) {
    if (!("ResTarget" in entry)) continue;
    const col = entry.ResTarget.name;

    if (col === undefined || !credentialColumn(col)) continue;
    const node = valueNodeForTarget(entry.ResTarget.val);

    if (node !== undefined) collectParamIndexes(node, out);
  }
}

function insertSensitiveParams(stmt: InsertStmt, out: Set<number>): void {
  const cols = (stmt.cols ?? []).map((entry) =>
    "ResTarget" in entry ? (entry.ResTarget.name ?? "") : ""
  );

  const select = stmt.selectStmt;

  if (select === undefined || !("SelectStmt" in select)) return;

  for (const row of select.SelectStmt.valuesLists ?? []) {
    if (!("List" in row)) continue;
    const items = row.List.items ?? [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];

      if (item !== undefined && credentialColumn(cols[i] ?? "")) collectParamIndexes(item, out);
    }
  }
}

interface AstColumnNode {
  readonly ColumnRef?: { readonly fields?: ReadonlyArray<Node> };
}

function fieldNames(node: AstColumnNode) {
  return (node.ColumnRef?.fields ?? []).flatMap((field) =>
    "String" in field && field.String.sval !== undefined ? [field.String.sval] : []
  );
}

function collectColumns(value: AstTree | AstColumnNode, out: Array<string>): void {
  if (Array.isArray(value)) {
    for (const item of value)
      if (Predicate.isObject(item) || Array.isArray(item)) collectColumns(item, out);

    return;
  }

  if ("ColumnRef" in value && Predicate.isObject(value.ColumnRef)) out.push(...fieldNames(value));

  for (const child of Object.values(value))
    if (Predicate.isObject(child) || Array.isArray(child)) collectColumns(child, out);
}

/** The operands of top-level AND and OR; NOT and everything else is one predicate. */
function boolLeaves(node: Node): ReadonlyArray<Node> {
  if (!("BoolExpr" in node) || node.BoolExpr.boolop === "NOT_EXPR") return [node];

  return (node.BoolExpr.args ?? []).flatMap(boolLeaves);
}

function whereSensitiveParams(where: Node | undefined, out: Set<number>): void {
  for (const leaf of where === undefined ? [] : boolLeaves(where)) {
    const columns: Array<string> = [];
    collectColumns(leaf, columns);

    if (columns.some(credentialColumn)) collectParamIndexes(leaf, out);
  }
}

/** Independent Postgres AST oracle: 0-based parameter indexes bound to credential columns. */
function astSensitiveParams(sql: string): ReadonlySet<number> {
  const ast = parseSync(sql);
  const stmt = ast.stmts?.[0]?.stmt;
  const sensitive = new Set<number>();

  if (stmt === undefined) return sensitive;

  if ("UpdateStmt" in stmt) {
    updateSensitiveParams(stmt.UpdateStmt, sensitive);
    whereSensitiveParams(stmt.UpdateStmt.whereClause, sensitive);
  } else if ("DeleteStmt" in stmt) whereSensitiveParams(stmt.DeleteStmt.whereClause, sensitive);
  else if ("InsertStmt" in stmt) insertSensitiveParams(stmt.InsertStmt, sensitive);

  return sensitive;
}

const KNOWN_SECRET = "hunter2-Kx9";

const KNOWN = [Redacted.make(KNOWN_SECRET)];

/** Credential columns are always redacted; elsewhere only a known secret is scrubbed. */
function expectParam(
  out: DataValue | undefined,
  param: string | number,
  sensitive: boolean,
  label: string
) {
  if (sensitive) expect(out, `credential-redacted:${label}`).toBe("[redacted]");
  else if (String(param).includes(KNOWN_SECRET)) {
    const text = Predicate.isString(out) ? out : JSON.stringify(out);
    expect(text, `known-secret-scrubbed:${label}`).not.toContain(KNOWN_SECRET);
    expect(text, `surrounding-text-kept:${label}`).toContain("note:");
  } else expect(out, `non-credential-preserved:${label}`).toBe(param);
}

function assertPgRedactionMatchesAst(sql: string, params: ReadonlyArray<string | number>) {
  const sensitive = astSensitiveParams(sql);
  const plan = writePlan(sql, PG_SOURCE, PG_MODE);
  const out = writeParams(plan, PG_MODE, params, KNOWN);

  for (let i = 0; i < params.length; i++)
    expectParam(out[i], params[i]!, sensitive.has(i), `$${i + 1}`);
}

/** Some values embed the known secret, so it must be scrubbed outside credential columns too. */
const paramValue = (idx: number, leak: boolean) => (leak ? `note: ${KNOWN_SECRET}!` : `val_${idx}`);

const colGen = gen.record({
  name: gen.constantFrom(
    "v",
    "note",
    "email",
    "password",
    "password_hash",
    "api_token",
    "client_secret",
    "private_key"
  ),
  quoted: gen.bool(),
  leak: gen.bool(),
  exprKind: gen.constantFrom<"direct" | "concat" | "coalesce">("direct", "concat", "coalesce"),
});

const renderIdent = (name: string, quoted: boolean, quote: '"' | "`") =>
  quoted ? `${quote}${name}${quote}` : name;

const renderExpr = (kind: "direct" | "concat" | "coalesce", placeholder: string) => {
  if (kind === "concat") return `concat(${placeholder}, '$1,WHERE')`;

  if (kind === "coalesce") return `coalesce(${placeholder}, 'SET ?')`;

  return placeholder;
};

propTest(
  "Postgres UPDATE writeParams agrees with libpg-query AST on credential bindings",
  property(
    gen.array(colGen, { minLength: 1, maxLength: 4 }),
    gen.bool(),
    gen.bool(),
    (cols, hasWhere, reuseFirstInWhere) => {
      const unique = cols.filter((c, i) => cols.findIndex((o) => o.name === c.name) === i);
      const params: Array<string | number> = [];

      const sets = unique.map((col) => {
        const idx = params.length + 1;
        params.push(paramValue(idx, col.leak));

        return `${renderIdent(col.name, col.quoted, '"')} = ${renderExpr(col.exprKind, `$${idx}`)}`;
      });

      let where = "";

      if (hasWhere) {
        if (reuseFirstInWhere) {
          where = " WHERE id = $1";
        } else {
          const idx = params.length + 1;
          params.push(idx);
          where = ` WHERE id = $${idx}`;
        }
      }

      const sql = `UPDATE users SET ${sets.join(", ")}${where}`;
      assertPgRedactionMatchesAst(sql, params);
    }
  )
);

propTest(
  "Postgres INSERT writeParams agrees with libpg-query AST on credential bindings",
  property(
    gen.array(colGen, { minLength: 1, maxLength: 3 }),
    gen.int({ min: 1, max: 2 }),
    (cols, rowCount) => {
      const unique = cols.filter((c, i) => cols.findIndex((o) => o.name === c.name) === i);
      const params: Array<string | number> = [];
      const rows: Array<string> = [];

      for (let r = 0; r < rowCount; r++) {
        const values = unique.map((col) => {
          const idx = params.length + 1;
          params.push(paramValue(idx, col.leak));

          return renderExpr(col.exprKind, `$${idx}`);
        });

        rows.push(`(${values.join(", ")})`);
      }

      const colNames = unique.map((c) => renderIdent(c.name, c.quoted, '"')).join(", ");
      const sql = `INSERT INTO users (${colNames}) VALUES ${rows.join(", ")}`;
      assertPgRedactionMatchesAst(sql, params);
    }
  )
);

propTest(
  "MySQL UPDATE and INSERT writeParams redact every credential binding",
  property(
    gen.constantFrom<"UPDATE" | "INSERT">("UPDATE", "INSERT"),
    gen.array(colGen, { minLength: 1, maxLength: 3 }),
    gen.constantFrom("", "NO_BACKSLASH_ESCAPES"),
    (kind, cols, sqlMode) => {
      const unique = cols.filter((c, i) => cols.findIndex((o) => o.name === c.name) === i);
      const mode: LexicalMode = { engine: "mysql", sqlMode };
      const source = makeSource("mysql");
      const params: Array<string | number> = [];
      const expectedSensitive = new Set<number>();

      let sql: string;

      if (kind === "UPDATE") {
        const sets = unique.map((col) => {
          const idx = params.length;
          params.push(paramValue(idx, col.leak));

          if (credentialColumn(col.name)) expectedSensitive.add(idx);

          return `${renderIdent(col.name, col.quoted, "`")} = ${renderExpr(col.exprKind, "?")}`;
        });

        params.push(42);
        sql = `UPDATE users SET ${sets.join(", ")} WHERE id = ?`;
      } else {
        const values = unique.map((col) => {
          const idx = params.length;
          params.push(paramValue(idx, col.leak));

          if (credentialColumn(col.name)) expectedSensitive.add(idx);

          return renderExpr(col.exprKind, "?");
        });

        const colNames = unique.map((c) => renderIdent(c.name, c.quoted, "`")).join(", ");
        sql = `INSERT INTO users (${colNames}) VALUES (${values.join(", ")})`;
      }

      const plan = writePlan(sql, source, mode);
      const out = writeParams(plan, mode, params, KNOWN);

      for (let i = 0; i < params.length; i++)
        expectParam(out[i], params[i]!, expectedSensitive.has(i), `mysql:${kind}:${i}`);
    }
  )
);

const predicateGen = gen.record({
  column: colGen,
  form: gen.constantFrom<"eq" | "in" | "between">("eq", "in", "between"),
  joiner: gen.constantFrom("AND", "OR"),
});

propTest(
  "Postgres UPDATE and DELETE WHERE predicates agree with libpg-query AST on credential bindings",
  property(
    gen.constantFrom<"UPDATE" | "DELETE">("UPDATE", "DELETE"),
    gen.array(predicateGen, { minLength: 1, maxLength: 4 }),
    (kind, predicates) => {
      const params: Array<string | number> = kind === "UPDATE" ? [1] : [];

      const next = (leak: boolean) => {
        params.push(paramValue(params.length + 1, leak));

        return `$${params.length}`;
      };

      const where = predicates
        .map(({ column, form, joiner }, i) => {
          const name = renderIdent(column.name, column.quoted, '"');
          const prefix = i === 0 ? "" : ` ${joiner} `;

          if (form === "in") return `${prefix}${name} IN (${next(column.leak)}, ${next(false)})`;

          if (form === "between")
            return `${prefix}${name} BETWEEN ${next(column.leak)} AND ${next(false)}`;

          return `${prefix}${name} = ${next(column.leak)}`;
        })
        .join("");

      const head = kind === "UPDATE" ? "UPDATE users SET v = $1" : "DELETE FROM users";
      assertPgRedactionMatchesAst(`${head} WHERE ${where}`, params);
    }
  )
);

// Regressions for write-redaction credential leaks, ENG-1455.

test("write-redaction-multi-digit-param", () => {
  const sql =
    "UPDATE users SET c1=$1,c2=$2,c3=$3,c4=$4,c5=$5,c6=$6,c7=$7,c8=$8,c9=$9,password=$10 WHERE id=$1";

  assertPgRedactionMatchesAst(sql, [1, 2, 3, 4, 5, 6, 7, 8, 9, "SUPERSECRET"]);
});

test("write-redaction-insert-array-comma", () => {
  assertPgRedactionMatchesAst("INSERT INTO users (tags, password) VALUES (ARRAY[1, 2], $1)", [
    "SUPERSECRET",
  ]);
});

test("write-redaction-update-tuple-set", () => {
  assertPgRedactionMatchesAst("UPDATE users SET (v, password) = ($1, $2) WHERE id = $3", [
    1,
    "SUPERSECRET",
    3,
  ]);
});

test("write-redaction-mysql-qualified-column", () => {
  const mode: LexicalMode = { engine: "mysql", sqlMode: "" };
  const source = makeSource("mysql");
  const plan = writePlan("UPDATE users SET users.password = ? WHERE id = ?", source, mode);
  const out = writeParams(plan, mode, ["SUPERSECRET", 1], []);

  expect(out[0], "qualified-column-redacted").toBe("[redacted]");
});

test("write redaction covers pwd, pass, passphrase, pin, otp and access_key (V-226)", () => {
  const update = writePlan("UPDATE users SET pwd = $1 WHERE id = $2", PG_SOURCE, PG_MODE);
  expect(writeParams(update, PG_MODE, ["hunter2", 7], KNOWN)).toEqual(["[redacted]", 7]);

  const insert = writePlan(
    "INSERT INTO u (passphrase, pin, otp_seed, pass, auth_hash, access_key, note) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    PG_SOURCE,
    PG_MODE
  );

  expect(writeParams(insert, PG_MODE, ["a", "b", "c", "d", "e", "f", "g"], KNOWN)).toEqual([
    ...Array.from({ length: 6 }, () => "[redacted]"),
    "g",
  ]);
});

test("write-redaction-where-credential", () => {
  assertPgRedactionMatchesAst("UPDATE users SET seen = $1 WHERE api_token = $2", [1, "tok_live"]);
  assertPgRedactionMatchesAst("DELETE FROM devices WHERE token = $1 AND id = $2", ["tok_live", 2]);

  const mode: LexicalMode = { engine: "mysql", sqlMode: "" };

  const plan = writePlan(
    "DELETE FROM devices WHERE token = ? OR id = ?",
    makeSource("mysql"),
    mode
  );

  expect(writeParams(plan, mode, ["tok_live", 2], [])).toEqual(["[redacted]", 2]);
});

test("write-redaction-ddl-credential", () => {
  const plan = writePlan("CREATE TABLE x AS SELECT $1 AS password", PG_SOURCE, PG_MODE);

  expect(writeParams(plan, PG_MODE, ["hunter2"], [])).toEqual(["[redacted]"]);
});

test("write-redaction-e-string-continuation", () => {
  const sql = "UPDATE users SET note = E'a'\n'\\'' , password = $1 --'\n WHERE id = $2";
  assertPgRedactionMatchesAst(sql, ["hunter2", 7]);
});

test("write-redaction-credential-table-hides-every-binding (V-269)", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<DataValue>]> = [
    ["INSERT INTO api_tokens (user_id, value) VALUES ($1, $2)", [7, "tok-live-9f8e7d"]],
    ["INSERT INTO secrets (name, value) VALUES ($1, $2)", ["stripe", "whsec-live-123"]],
    ["UPDATE user_passwords SET hash = $1 WHERE user_id = $2", ["bcrypt-hash", 7]],
    ["UPDATE credentials SET data = $1 WHERE id = $2", ["cred-blob-1", 7]],
    ["DELETE FROM password_resets WHERE code = $1", ["reset-code-1"]],
    // The schema, or a store word in the table's name, says the rows are credentials.
    ["INSERT INTO secrets.items (id, value) VALUES ($1, $2)", [1, "S3CRET"]],
    ["INSERT INTO credentials.entries (id, value) VALUES ($1, $2)", [1, "S3CRET"]],
    ["INSERT INTO vault.kv (id, value) VALUES ($1, $2)", [1, "S3CRET"]],
    ["UPDATE sessions SET data = $1 WHERE id = $2", ["sess-blob", 7]],
    ["INSERT INTO oauth_clients (id, value) VALUES ($1, $2)", [1, "S3CRET"]],
    ["INSERT INTO ssh_keys (id, value) VALUES ($1, $2)", [1, "S3CRET"]],
    ["INSERT INTO otp_devices (id, value) VALUES ($1, $2)", [1, "S3CRET"]],
    ["INSERT INTO user_auth (id, value) VALUES ($1, $2)", [1, "S3CRET"]],
  ];

  for (const [sql, params] of cases)
    expect(writeParams(writePlan(sql, PG_SOURCE, PG_MODE), PG_MODE, params, []), sql).toEqual(
      params.map(() => "[redacted]")
    );

  const ordinary = writePlan(
    "UPDATE public.orders SET seen = $1 WHERE id = $2",
    PG_SOURCE,
    PG_MODE
  );

  expect(writeParams(ordinary, PG_MODE, [1, 2], [])).toEqual([1, 2]);
});

test("write-redaction-credential-column-names (V-226)", () => {
  for (const column of ["recovery_codes", "session_id", "dsn", "database_url", "hash", "cvv"])
    expect(credentialColumn(column), column).toBe(true);

  for (const column of ["name", "seen_at", "user_id", "status"])
    expect(credentialColumn(column), column).toBe(false);
});
