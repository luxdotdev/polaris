import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { resultVisibility, type ReadCatalog } from "./readVisibility.ts";
import { runRead } from "./sqlite/jobs.ts";

const catalog: ReadCatalog = {
  relations: [
    {
      name: "users",
      columns: ["id", "email", "password", "distinctrow"].map((name) => ({ name })),
    },
  ],
};

const mysql = { engine: "mysql", sqlMode: "", foldTableNames: false } as const;

const sqlite = { engine: "sqlite" } as const;

test("V-537: an exact-case MySQL table name still resolves beside a differently cased CTE", () => {
  const sql = "WITH USERS AS (SELECT 1 AS n) SELECT email FROM users";

  expect(resultVisibility(sql, [{ name: "email" }], mysql, catalog)).toEqual({
    columns: [false],
    untraced: false,
  });
});

test("V-538: the second veto can hide a non-ASCII spelling even with a safe origin", () => {
  const sql = "SELECT email AS `Émail` FROM users";

  expect(resultVisibility(sql, [{ name: "Émail" }], mysql, catalog)).toEqual({
    columns: [true],
    untraced: true,
  });
});

test("V-539: SQLite binds a string-quoted alias when tracing a public column", () => {
  const sql = "SELECT u.email FROM users AS 'u'";

  expect(resultVisibility(sql, [{ name: "email" }], sqlite, catalog)).toEqual({
    columns: [false],
    untraced: false,
  });
});

test("V-540: SQLite treats distinctrow as a public column rather than a SELECT modifier", () => {
  const sql = "SELECT distinctrow AS number FROM users";

  expect(resultVisibility(sql, [{ name: "number" }], sqlite, catalog)).toEqual({
    columns: [false],
    untraced: false,
  });
});

test("V-541: SQLite omits unsafe defaults in credential-named definitions but retains ordinary definitions", () => {
  using db = new Database(":memory:");
  db.exec(
    "CREATE TABLE notes (title TEXT); CREATE TABLE positions (password TEXT, ordinal INTEGER DEFAULT 23)"
  );

  const result = runRead(db, {
    kind: "read",
    file: ":memory:",
    sql: "SELECT name, sql FROM sqlite_schema",
    params: [],
    limit: 10,
    relations: true,
  });

  expect(result.rows).toEqual([
    ["notes", "CREATE TABLE notes (title TEXT)"],
    ["positions", "[redacted]"],
  ]);
});
