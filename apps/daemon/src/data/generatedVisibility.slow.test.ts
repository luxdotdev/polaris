import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SQL } from "bun";
import { DataSource } from "@polaris/protocol";
import { Redacted } from "effect";
import { parseConnection } from "./connection.ts";
import { executeRead } from "./execution.ts";
import { DataPools, sqlOptions } from "./pools.ts";
import { resultVisibility } from "./readVisibility.ts";
import { runRead } from "./sqlite/jobs.ts";

const query = "SELECT indirect AS summary, label AS caption FROM gv_view";

const emptyRead = "SELECT mirror AS summary, label AS caption FROM gv_items";

// These fixtures contain no rows; the assertions are about the visibility decision alone.
test("SQLite classifies direct and chained generated columns through a view (V-553)", () => {
  using db = new Database(":memory:");
  db.exec(`CREATE TABLE gv_items (password TEXT, title TEXT,
    "mirror" TEXT GENERATED ALWAYS AS (substr("password", 1, 4)),
    indirect TEXT AS (coalesce(mirror, 'placeholder')),
    label TEXT AS (upper(title)), CHECK (length(title) > 0));
    CREATE VIEW gv_view AS SELECT indirect, label FROM gv_items;`);

  const { columns, relations } = runRead(db, {
    kind: "read",
    file: ":memory:",
    sql: query,
    params: [],
    limit: 1,
    relations: true,
  });

  expect(
    resultVisibility(query, columns, { engine: "sqlite" }, { relations: relations ?? [] }).columns
  ).toEqual([true, false]);
});

for (const engine of ["postgres", "mysql"] as const) {
  const url = process.env[engine === "postgres" ? "POLARIS_TEST_PG_URL" : "POLARIS_TEST_MYSQL_URL"];

  test.skipIf(!url)(
    `${engine} classifies generated column origins from the server (V-553)`,
    async () => {
      const parsed = parseConnection({
        name: "gv",
        url: Redacted.make(url!),
        foundIn: { kind: "manual" },
      })!;

      const { connection } = parsed;

      const source = new DataSource({
        id: `gv-${engine}`,
        name: "gv",
        engine,
        host: connection.hostname,
        port: connection.port,
        database: connection.database,
        user: connection.username,
        locality: "local",
        foundIn: { kind: "manual" },
        access: "read",
        writes: "ask",
        label: { text: "", colour: "none" },
      });

      const pools = new DataPools();

      const admin = new SQL({
        ...sqlOptions(source, connection),
        allowPublicKeyRetrieval: engine === "mysql",
      });

      const indirect = engine === "mysql" ? ", indirect varchar(60) AS (upper(mirror)) STORED" : "";

      try {
        await admin.unsafe(`CREATE TABLE gv_items (password varchar(60), title varchar(60),
        mirror varchar(60) GENERATED ALWAYS AS (lower(password)) STORED,
        label varchar(60) GENERATED ALWAYS AS (upper(title)) STORED${indirect})`);
        await admin.unsafe(
          `CREATE VIEW gv_view AS SELECT ${engine === "mysql" ? "indirect" : "mirror AS indirect"}, label FROM gv_items`
        );

        for (const sql of [emptyRead, query]) {
          const result = await executeRead(
            pools,
            { source, connection, sql, limit: 1, redact: true },
            AbortSignal.timeout(30_000)
          );

          expect(result.hidden, sql).toEqual([true, false]);
        }
      } finally {
        await admin.unsafe("DROP VIEW IF EXISTS gv_view");
        await admin.unsafe("DROP TABLE IF EXISTS gv_items");
        await pools.close();
        await admin.close({ timeout: 0 });
      }
    }
  );
}
