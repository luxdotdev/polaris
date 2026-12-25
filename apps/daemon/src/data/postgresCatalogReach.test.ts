import { expect, test } from "bun:test";
import { mentions } from "./postgresCatalogReach.ts";

const MODE = { engine: "postgres", standardConformingStrings: true } as const;

const readBy = (body: string, language = "plpgsql", searches = false) =>
  mentions({ body, language, searches }, MODE)
    ?.filter(({ read }) => read)
    .map(({ schema, name }) => (schema === undefined ? name : `${schema}.${name}`));

test.each([
  ["BEGIN RETURN (SELECT count(*) FROM pg_class); END", ["pg_class"]],
  ["SELECT 1 FROM orders o JOIN pg_catalog.pg_type t ON true", ["orders", "pg_catalog.pg_type"]],
  ["SELECT 1 FROM orders, items", ["orders", "items"]],
  ["TABLE orders", ["orders"]],
  // An alias, a column, a CTE, a comment and a string aren't relations it reads.
  ["SELECT activity FROM orders activity WHERE activity.id > 0", ["orders"]],
  ["WITH activity AS (SELECT 1 FROM orders) SELECT 1 FROM activity", ["orders"]],
  ["SELECT 'from pg_class' FROM orders -- from pg_type", ["orders"]],
  ["SELECT extract(year FROM placed) FROM orders", ["orders"]],
  // A window's name hides no relation, and a variable after INTO isn't one.
  ["SELECT 1 FROM orders WINDOW w AS (ORDER BY 1), orders AS (ORDER BY 2)", ["orders"]],
  ["BEGIN SELECT id, total FROM orders INTO x, activity; END", ["orders"]],
])("the relations a function's text reads: %s", (body, expected) => {
  expect(readBy(body)).toEqual(expected);
});

test("a text that can't say what it reads is told apart from one that reads nothing", () => {
  expect(readBy("BEGIN RETURN 1; END")).toEqual([]);
  expect(readBy("BEGIN EXECUTE q INTO r; RETURN r; END")).toBeUndefined();
  expect(readBy("return 1", "plpython3u")).toBeUndefined();
  expect(readBy("SELECT 1 FROM tables", "sql", true)).toBeUndefined();
  expect(readBy("SELECT 'cut short", "sql")).toBeUndefined();
});
