import { expect, test } from "bun:test";
import { hiddenColumns, type ReadCatalog, type ReadColumn } from "./readVisibility.ts";

const columns = (...names: ReadonlyArray<string>) =>
  names.map((name, i) => ({ name, number: i + 1 }));

const CATALOG: ReadCatalog = {
  relations: [
    { id: 1, name: "users", columns: columns("id", "email", "password") },
    { id: 2, name: "orders", columns: columns("id", "total", "status") },
    { id: 3, name: "api_tokens", columns: columns("id", "value") },
    {
      id: 4,
      name: "leaky",
      columns: columns("id", "p"),
      definition: "SELECT id, password AS p FROM users",
    },
    { id: 5, name: "settings", columns: columns("id", "value") },
  ],
};

const MYSQL = { engine: "mysql", sqlMode: "" } as const;

const hidden = (sql: string, ...names: ReadonlyArray<string>) =>
  hiddenColumns(
    sql,
    names.map((name) => ({ name })),
    MYSQL,
    CATALOG
  );

const pgHidden = (sql: string, result: ReadonlyArray<ReadColumn>, catalog: ReadCatalog = CATALOG) =>
  hiddenColumns(sql, result, { engine: "postgres" }, catalog);

test("a column the driver traces to a table is judged by that table's column, not its name (V-310)", () => {
  // The origins PostgreSQL gives: a table's OID and attribute number, 0 for an expression.
  expect(
    pgHidden("SELECT id, password/**/id, u, email AS e, lower(email) FROM users u", [
      { name: "id", table: 1, number: 1 },
      { name: "id", table: 1, number: 3 },
      { name: "u", table: 1, number: 0 },
      { name: "e", table: 1, number: 2 },
      { name: "lower", table: 0, number: 0 },
    ])
  ).toEqual([false, true, true, false, true]);
  expect(pgHidden("SELECT p FROM leaky", [{ name: "p", table: 4, number: 2 }])).toEqual([true]);
  expect(
    pgHidden("SELECT t.value, s.value FROM api_tokens t, settings s", [
      { name: "value", table: 3, number: 2 },
      { name: "value", table: 5, number: 2 },
    ])
  ).toEqual([true, false]);
});

test("PostgreSQL's unlisted fallback requires a plain name and a known table OID", () => {
  const catalog = { relations: [], unlisted: true, tables: [1] };

  const result = [
    { name: "id", table: 1, number: 1 },
    { name: "p", table: 4, number: 2 },
    { name: "label", table: 1, number: 2 },
  ];

  expect(pgHidden("SELECT u.id, v.p, u.email AS label FROM users u, v", result, catalog)).toEqual([
    false,
    true,
    true,
  ]);
});

test("a column without an origin is hidden once a credential can reach it, and shown otherwise", () => {
  const expression = [{ name: "a", table: 0, number: 0 }];

  for (const sql of [
    "SELECT 0 AS a FROM orders UNION ALL SELECT * FROM users",
    "SELECT 0 AS a FROM orders UNION ALL TABLE users",
    "SELECT x.a || '' AS a FROM users AS x(i, e, a)",
    "SELECT to_jsonb(u.*) AS a FROM users u",
    "SELECT u.record_out AS a FROM users u",
    "SELECT meta ->> 'password' AS a FROM orders",
  ])
    expect(pgHidden(sql, expression), sql).toEqual([true]);

  for (const sql of [
    "SELECT count(*) AS a FROM users",
    "SELECT upper(email) AS a FROM users",
    "SELECT id * 2 AS a FROM users UNION SELECT total FROM orders",
    "SELECT extract(year FROM created_at) AS a, created_at FROM users",
    "SELECT status AS a FROM orders UNION ALL SELECT status FROM orders",
    "SELECT o AS a FROM orders o",
    "SELECT sum(total) AS a -- never the password\nFROM orders",
  ])
    expect(pgHidden(sql, expression), sql).toEqual([false]);

  expect(pgHidden("SELECT reads() AS a", expression, { ...CATALOG, hiddenReads: true })).toEqual([
    true,
  ]);
});

test("without origins, a name given to anything is hidden and a plain column stays (V-310)", () => {
  for (const [sql, name] of [
    ["SELECT email FROM users UNION ALL SELECT password FROM users", "email"],
    ["SELECT p FROM (SELECT password#\n p FROM users) x", "p"],
    ["SELECT id, CASE WHEN 1 THEN password END id FROM users", "id"],
    ["SELECT /* , email, */ CASE WHEN 1 THEN password END email FROM users", "email"],
    ["SELECT password 'email' FROM users", "email"],
    ["SELECT password 'e\\mail' FROM users", "email"],
    ["SELECT p FROM leaky", "p"],
    ["SELECT * FROM leaky", "p"],
    ["SELECT value FROM api_tokens", "value"],
  ] as const)
    expect(hidden(sql, name), sql).toEqual([true]);

  for (const [sql, name] of [
    ["SELECT u.email FROM users u JOIN orders o ON o.id = u.id WHERE u.password <> ''", "email"],
    ["SELECT total t FROM orders", "t"],
    ["SELECT CASE WHEN total > 1 THEN 'big' END size FROM orders", "size"],
    ["SELECT * FROM orders UNION ALL SELECT * FROM orders", "status"],
    ["SELECT value FROM settings", "value"],
  ] as const)
    expect(hidden(sql, name), sql).toEqual([false]);
});

test("a wildcard is checked against every result position", () => {
  expect(
    hidden("SELECT * FROM users WHERE password IS NOT NULL", "id", "email", "password")
  ).toEqual([false, false, true]);
  expect(hidden("SELECT * FROM users", "email")).toEqual([true]);
  expect(hidden("SELECT id, email FROM users", "ID", "unexpected")).toEqual([false, true]);
});

test("SQLite's own identifier rules decide what a name is (V-310)", () => {
  const catalog: ReadCatalog = {
    relations: [
      ...CATALOG.relations.slice(0, 2),
      {
        name: "vué",
        columns: columns("id", "p"),
        definition: "CREATE VIEW vué AS SELECT id, password AS p FROM users",
      },
    ],
  };

  const shown = (sql: string, name: string) =>
    hiddenColumns(sql, [{ name }], { engine: "sqlite" }, catalog);

  for (const [sql, name] of [
    ["WITH 😀(a, b, c) AS (SELECT * FROM users) SELECT c FROM 😀", "c"],
    ["WITH left(a, b, c) AS (SELECT * FROM users) SELECT c FROM left", "c"],
    ["SELECT p FROM vué", "p"],
    ["SELECT p FROM \ufeffvué", "p"],
    ["WITH c \v(a, b, c) AS (SELECT * FROM users) SELECT c FROM c", "c"],
    ["SELECT * FROM (SELECT * FROM vué x, vué y)", "p:1"],
    ["SELECT * FROM (SELECT id, CASE WHEN 1 THEN password END id FROM users)", "id:1"],
    ["SELECT mod email FROM (SELECT password AS mod FROM users)", "email"],
    ["SELECT like email FROM (SELECT password AS like FROM users)", "email"],
    ["SELECT password\u00a0email FROM users", "email"],
  ] as const)
    expect(shown(sql, name), sql).toEqual([true]);

  expect(
    hiddenColumns(
      "SELECT * FROM (SELECT * FROM users x, users y)",
      columns("id", "email", "password", "id:1", "email:1", "password:1"),
      { engine: "sqlite" },
      catalog
    )
  ).toEqual([false, false, true, false, false, true]);
  expect(shown("SELECT email FROM users WHERE password <> '' ORDER BY email", "email")).toEqual([
    false,
  ]);
});

test("SQLite never proves a quoted name by treating it as a string", () => {
  const sql = 'SELECT "unresolved" AS label FROM users';

  expect(hiddenColumns(sql, columns("label"), { engine: "sqlite" }, CATALOG)).toEqual([true]);
});

test("SQLite row identity inherits the visibility of its integer primary key", () => {
  const catalog = {
    relations: [
      {
        name: "users",
        columns: columns("password"),
        rowid: true,
        rowidKey: "password",
        rowidLabel: "password",
      },
    ],
  };

  expect(
    hiddenColumns("SELECT rowid AS id FROM users", columns("id"), { engine: "sqlite" }, catalog)
  ).toEqual([true]);
});

test("a statement that can't be split into tokens hides every column", () => {
  expect(hidden("SELECT 'open FROM orders", "status")).toEqual([true]);
});
