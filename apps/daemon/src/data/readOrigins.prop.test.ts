import { expect } from "bun:test";
import { Database } from "bun:sqlite";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { hiddenColumns } from "./readVisibility.ts";
import { runRead } from "./sqlite/jobs.ts";

const layers = gen.array(gen.int({ min: 0, max: 2 }), { minLength: 1, maxLength: 8 });

propTest(
  "SQLite traces plain columns through nested scopes, not unrelated computed output",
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

    const sql = `SELECT item.label, length(item.label) AS size FROM (${nested}) AS item`;

    const { rows, columns, relations, width } = runRead(db, {
      kind: "read",
      file: ":memory:",
      sql,
      params: [],
      limit: 1,
      relations: true,
    });

    expect(rows).toEqual([["public", 6]]);
    expect(relations).not.toBeNull();
    expect(
      hiddenColumns(sql, columns, { engine: "sqlite" }, { relations: relations ?? [] }, width)
    ).toEqual([false, true]);
  })
);
