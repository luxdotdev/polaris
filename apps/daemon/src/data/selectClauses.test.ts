import { expect, test } from "bun:test";
import { mentions } from "./postgresCatalogReach.ts";
import { readTokens } from "./readTokens.ts";
import { CLAUSES, MYSQL_STATEMENTS, QUALIFY, TABLESAMPLE } from "./selectClauses.testing.ts";
import { storedCalls } from "./storedCalls.ts";
import { tableRefs } from "./tableRefs.ts";

const mysql = (version?: number, sqlMode = "") => ({ engine: "mysql", sqlMode, version }) as const;

const V80 = mysql(80_046);

const V84 = mysql(80_413);

const V9 = mysql(90_704);

const calls = (sql: string, mode: ReturnType<typeof mysql>, writer: "server" | "person") =>
  storedCalls(readTokens(sql, mode)!, "app", writer, mode).map((key) => key.split("\0")[1]);

const tables = (sql: string, mode = V80) =>
  tableRefs(readTokens(sql, mode)!, "app").map(({ name }) => name);

const MYSQL_CALLS = [...CLAUSES.mysql, ...MYSQL_STATEMENTS].map(
  ([name, sql]) => [name, sql] as const
);

test.each(MYSQL_CALLS)("MySQL: a stored function called in %s is seen", (_, sql) => {
  expect(calls(sql.replaceAll("F()", "probe()"), V80, "person")).toEqual(["probe"]);
  expect(calls(sql.replaceAll("F()", "`probe`()"), V80, "server")).toEqual(["probe"]);
});

test.each(QUALIFY)("MySQL: a stored function called in QUALIFY is seen: %s", (sql) => {
  for (const mode of [mysql(), V80, V84, V9])
    expect(calls(sql.replaceAll("F()", "probe()"), mode, "person")).toContain("probe");
});

test.each([
  ...CLAUSES.postgres.map(([name, sql]) => [name, sql] as const),
  ["TABLESAMPLE", TABLESAMPLE],
])("PostgreSQL: a function called in %s is seen", (_, sql) => {
  const found = mentions(
    { language: "sql", body: sql.replaceAll("F()", "probe()"), searches: false },
    { engine: "postgres", standardConformingStrings: true }
  );

  expect(found?.filter(({ called }) => called).map(({ name }) => name)).toContain("probe");
});

test.each([
  ["SELECT sum(id) OVER w FROM a WINDOW w AS (PARTITION BY id), v AS (ORDER BY id)", ["a"]],
  ["SELECT 1 FROM a JOIN b ON a.id = b.id WINDOW w AS (ORDER BY 1), v AS (ORDER BY 2)", ["a", "b"]],
  // Every table around an index hint or a partition list, and none of the names in it.
  ["SELECT 1 FROM a USE INDEX (i, j), b", ["a", "b"]],
  ["SELECT 1 FROM a USE INDEX FOR ORDER BY (i, j) JOIN b", ["a", "b"]],
  ["SELECT 1 FROM a USE INDEX FOR GROUP BY (i), b", ["a", "b"]],
  ["SELECT 1 FROM a FORCE KEY FOR JOIN (i, j) JOIN b", ["a", "b"]],
  ["SELECT 1 FROM a PARTITION (p, q), b", ["a", "b"]],
  // The names after INTO are variables, and those after OF are aliases.
  ["SELECT id, total FROM a INTO x, y", ["a"]],
  ["SELECT id, total FROM a JOIN b ON a.id = b.id INTO x, y", ["a", "b"]],
  ["SELECT 1 FROM a, b FOR UPDATE OF a, b", ["a", "b"]],
  ["SELECT 1 FROM a LOCK IN SHARE MODE", ["a"]],
  ["SELECT 1 FROM a UNION TABLE b", ["a", "b"]],
])("MySQL: the tables of %s", (sql, expected) => {
  expect(tables(sql)).toEqual(expected);
});

test("MySQL: a word that a later version reserves may be an alias before it", () => {
  expect(tables("SELECT 1 FROM a qualify, b", V80)).toEqual(["a", "b"]);
  expect(tables("SELECT 1 FROM a intersect, b", mysql(80_030))).toEqual(["a", "b"]);
  expect(tables("SELECT 1 FROM a QUALIFY x OVER (PARTITION BY y), z", V84)).toEqual(["a"]);
});

test("MySQL: a name counts as built in only where this version has it", () => {
  const seen = (name: string) =>
    [mysql(), V80, V84, V9].map((mode) => calls(`RETURN ${name}('a')`, mode, "person").length > 0);

  expect(seen("concat")).toEqual([false, false, false, false]);
  expect(seen("sha")).toEqual([true, false, false, true]);
  expect(seen("md5")).toEqual([true, false, false, true]);
  expect(seen("string_to_vector")).toEqual([true, true, true, false]);
  expect(calls("BEGIN DECLARE n FIXED(10, 2); RETURN n; END", V80, "person")).toEqual([]);
});

test("MySQL: a space before the bracket makes some built-ins a stored function's name", () => {
  expect(calls("SELECT count (1), concat ('a'), sum(1)", V80, "person")).toEqual(["count"]);
  expect(calls("SELECT count (1)", mysql(80_046, "IGNORE_SPACE"), "person")).toEqual([]);
});

test("MySQL: the columns named after a derived table aren't a call", () => {
  expect(calls("SELECT a FROM (SELECT 1) AS d(a), (SELECT 2) e(b)", V80, "person")).toEqual([]);
  expect(calls("select `d`.`a` from (select 1 AS `1`) `d` (`a`)", V80, "server")).toEqual([]);
});
