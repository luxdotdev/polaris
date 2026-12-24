import { expect } from "bun:test";
import { Database } from "bun:sqlite";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { hiddenColumns } from "./readVisibility.ts";
import { runRead } from "./sqlite/jobs.ts";

const layers = gen.array(gen.int({ min: 0, max: 2 }), { minLength: 1, maxLength: 8 });

const read = (db: Database, sql: string) => {
  const { rows, columns, relations, width } = runRead(db, {
    kind: "read",
    file: ":memory:",
    sql,
    params: [],
    limit: 1,
    relations: true,
  });

  expect(relations).not.toBeNull();

  return {
    rows,
    hidden: hiddenColumns(
      sql,
      columns,
      { engine: "sqlite" },
      { relations: relations ?? [] },
      width
    ),
  };
};

propTest(
  "SQLite traces plain and modeled output through nested scopes, but not an unmodeled function",
  { seed: 0x526530n },
  property(layers, (nestings) => {
    using db = new Database(":memory:");
    db.exec(
      "CREATE TABLE catalog (title TEXT, password TEXT); INSERT INTO catalog(title) VALUES ('public');"
    );

    const nested = nestings.reduce((sql, nesting) => {
      if (nesting === 0) return `SELECT item.label FROM (${sql}) AS item`;

      if (nesting === 1) return `WITH source AS (${sql}) SELECT label FROM source`;

      return `SELECT * FROM (${sql})`;
    }, "SELECT title AS label FROM catalog");

    const sql = `SELECT item.label, length(item.label) AS size, unicode(item.label) AS first_code
      FROM (${nested}) AS item`;

    expect(read(db, sql)).toEqual({ rows: [["public", 6, 112]], hidden: [false, false, true] });
  })
);

const column = gen.constantFrom("title", "subtitle", "recovery_code");

const value = gen.constantFrom(null, "public", "draft");

const expression = gen.constantFrom<(a: string, b: string) => string>(
  (a, b) => `length(${a}) + length(${b})`,
  (a, b) => `coalesce(${a}, ${b}, '')`,
  (a, b) => `CASE WHEN ${a} IS NULL THEN ${b} ELSE ${a} END`,
  (a, b) => `CAST(${a} AS TEXT) || ${b}`,
  (a, b) => `min(${a}, ${b})`,
  (a, b) => `row_number() OVER (PARTITION BY ${a} ORDER BY ${b})`
);

propTest(
  "SQLite shows modeled expressions exactly when every referenced column is public",
  { seed: 0x526531n },
  property(
    gen.tuple(expression, column, column, value, value, value),
    ([render, a, b, x, y, z]) => {
      using db = new Database(":memory:");
      db.exec("CREATE TABLE catalog(title TEXT, subtitle TEXT, recovery_code TEXT)");
      db.run("INSERT INTO catalog VALUES (?, ?, ?)", [x, y, z]);

      const sql = `SELECT 1 AS one, ${render(a, b)} AS result FROM catalog`;
      expect(read(db, sql).hidden, sql).toEqual([false, [a, b].includes("recovery_code")]);
    }
  )
);
