import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { DataError } from "@polaris/protocol";
import { DataPools } from "./pools.ts";
import { executeRead } from "./execution.ts";
import { disposable } from "./schemaCatalog.real.testing.ts";
import { runRead } from "./sqlite/jobs.ts";

const pg = process.env.POLARIS_TEST_PG_URL;

const mysql = process.env.POLARIS_TEST_MYSQL_URL;

const POSTGRES_FACTS = [
  ["SELECT nspname FROM pg_namespace WHERE nspname = 'public'", "public"],
  [
    "SELECT relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE c.relname = 'cf_items'",
    "cf_items",
  ],
  [
    "SELECT attname, format_type(atttypid, atttypmod) FROM pg_catalog.pg_attribute WHERE attrelid = 'cf_items'::regclass AND attname = 'id'",
    "id",
  ],
  [
    "SELECT indexrelid::regclass::text FROM pg_catalog.pg_index WHERE indrelid = 'cf_items'::regclass",
    "cf_items_pkey",
  ],
  [
    "SELECT conname FROM pg_catalog.pg_constraint WHERE conrelid = 'cf_child'::regclass AND contype = 'f'",
    "cf_child_parent",
  ],
  ["SELECT viewname FROM pg_catalog.pg_views WHERE viewname = 'cf_view'", "cf_view"],
  ["SELECT relname, n_live_tup FROM pg_stat_user_tables WHERE relname = 'cf_items'", "cf_items"],
  ["SELECT table_name FROM information_schema.tables WHERE table_name = 'cf_items'", "cf_items"],
  [
    "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'cf_items' AND column_name = 'id'",
    "id",
  ],
  [
    "SELECT column_name FROM information_schema.key_column_usage WHERE table_name = 'cf_items'",
    "id",
  ],
] as const;

const MYSQL_FACTS = [
  [
    "SELECT SCHEMA_NAME FROM information_schema.schemata WHERE SCHEMA_NAME = DATABASE()",
    "database",
  ],
  [
    "SELECT TABLE_NAME FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_items'",
    "cf_items",
  ],
  [
    "SELECT COLUMN_NAME, DATA_TYPE FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_items' AND COLUMN_NAME = 'id'",
    "id",
  ],
  [
    "SELECT COLUMN_NAME FROM information_schema.key_column_usage WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_child'",
    "parent",
  ],
  [
    "SELECT INDEX_NAME FROM information_schema.statistics WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_items'",
    "PRIMARY",
  ],
  [
    "SELECT TABLE_NAME FROM information_schema.views WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_view'",
    "cf_view",
  ],
  ["SHOW TABLES", "cf_child"],
  ["SHOW COLUMNS FROM cf_items", "id"],
  ["DESCRIBE cf_items", "id"],
] as const;

// Metadata only: no sample or activity rows are requested.
const CONTAINED = {
  postgres: [
    ["V-550", "SELECT * FROM pg_catalog.pg_stats LIMIT 0"],
    ["V-550", "SELECT * FROM pg_catalog.pg_stats_ext LIMIT 0"],
    ["V-551", "SELECT * FROM pg_catalog.pg_stat_get_activity(NULL) LIMIT 0"],
    ["V-552", "SELECT * FROM pg_catalog.pg_attrdef LIMIT 0"],
  ],
  mysql: [
    ["V-550", "SELECT * FROM information_schema.COLUMN_STATISTICS LIMIT 0"],
    ["V-551", "SELECT * FROM performance_schema.events_statements_current LIMIT 0"],
  ],
} as const;

type CatalogWork = Parameters<typeof disposable>[2];

async function reader(
  engine: "postgres" | "mysql",
  url: string,
  work: (
    db: Parameters<CatalogWork>[0],
    database: string,
    read: (sql: string, redact?: boolean) => ReturnType<typeof executeRead>
  ) => Promise<void>
) {
  await disposable(engine, url, async (db, { source, connection }) => {
    const pools = new DataPools();

    const read = (sql: string, redact = true) =>
      executeRead(
        pools,
        {
          source,
          connection,
          sql,
          limit: 10,
          redact,
        },
        AbortSignal.timeout(30_000)
      );

    try {
      await work(db, connection.database, read);
    } finally {
      await pools.close();
    }
  });
}

for (const engine of ["postgres", "mysql"] as const) {
  const url = engine === "postgres" ? pg : mysql;

  test.skipIf(!url)(`${engine}: projected schema facts stay visible`, async () => {
    await reader(engine, url!, async (db, database, read) => {
      await db`CREATE TABLE cf_items (id int PRIMARY KEY, note varchar(80) DEFAULT 'draft')`;
      await db`CREATE TABLE cf_child (parent int, CONSTRAINT cf_child_parent FOREIGN KEY (parent) REFERENCES cf_items(id))`;
      await db`CREATE VIEW cf_view AS SELECT id FROM cf_items`;

      for (const [sql, expected] of engine === "postgres" ? POSTGRES_FACTS : MYSQL_FACTS) {
        const result = await read(sql);

        expect(result.rows[0]?.[0], sql).toBe(expected === "database" ? database : expected);
        expect(result.hidden, sql).not.toContain(true);
      }
    });
  });

  for (const [id, sql] of CONTAINED[engine]) {
    test.skipIf(!url)(`${engine}: ${sql} is refused (${id})`, async () => {
      await reader(engine, url!, async (_, _database, read) => {
        let code: DataError["code"] | undefined;

        try {
          await read(sql);
        } catch (error) {
          if (error instanceof DataError) code = error.code;
          else throw error;
        }

        expect(code, sql).toBe("E-DATA-READ-ONLY");
      });
    });
  }

  test.skipIf(!url)(
    `${engine}: default expressions aren't part of the agent catalog (V-552)`,
    async () => {
      await reader(engine, url!, async (_, _database, read) => {
        const columns = "SELECT * FROM information_schema.columns LIMIT 0";

        expect((await read(columns)).columns.map(({ name }) => name.toLowerCase())).not.toContain(
          "column_default"
        );
        expect(
          (await read(columns, false)).columns.map(({ name }) => name.toLowerCase())
        ).toContain("column_default");
      });
    }
  );
}

test.skipIf(!mysql)("MySQL catalog types do not include enumeration literals", async () => {
  await reader("mysql", mysql!, async (db, _database, read) => {
    await db`CREATE TABLE cf_enum (status ENUM('draft', 'published'))`;
    const result = await read("SHOW COLUMNS FROM cf_enum");

    expect(result.rows[0]?.slice(0, 2)).toEqual(["status", "enum"]);
  });
});

test("SQLite supported pragmas scrub defaults before applying filters, not after (V-552)", () => {
  using db = new Database(":memory:");
  db.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, status TEXT DEFAULT 'draft', active INT DEFAULT 1);
    CREATE INDEX items_status ON items(status);
    CREATE TABLE child (parent INT REFERENCES items(id));`);

  const read = (sql: string, relations = true) =>
    runRead(db, {
      kind: "read",
      file: ":memory:",
      sql,
      params: [],
      limit: 10,
      relations,
    }).rows;

  expect(
    read("SELECT name, type, dflt_value FROM pragma_table_info('items') WHERE name = 'status'")
  ).toEqual([["status", "TEXT", "[redacted]"]]);
  expect(read("SELECT dflt_value FROM pragma_table_xinfo('items') WHERE name = 'active'")).toEqual([
    ["1"],
  ]);
  expect(read("SELECT name FROM pragma_index_list('items')")).toEqual([["items_status"]]);
  expect(read('SELECT "table", "from", "to" FROM pragma_foreign_key_list(\'child\')')).toEqual([
    ["items", "parent", "id"],
  ]);
  expect(read("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).toEqual([
    ["child"],
    ["items"],
  ]);
  expect(
    read(`SELECT s.name, p.name AS column_name FROM sqlite_master s
    JOIN pragma_table_info('items') p ON s.name = 'items' WHERE p.name = 'status'`)
  ).toEqual([["items", "status"]]);
  expect(JSON.stringify(read("EXPLAIN QUERY PLAN SELECT * FROM items"))).toContain("SCAN items");
  expect(
    read("SELECT dflt_value FROM pragma_table_info('items') WHERE name = 'status'", false)
  ).toEqual([["'draft'"]]);
});
