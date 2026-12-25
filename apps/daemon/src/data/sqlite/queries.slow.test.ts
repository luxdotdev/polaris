/** SQLite reads, catalog and refused writes through the real DataQueries on temp files. */
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DataError, DataValueTags, SchemaTree, TableDetail } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { DataQueries } from "../index.ts";
import { sqliteRead } from "./client.ts";
import { openReadOnly, runCatalog } from "./jobs.ts";
import {
  rowCount,
  seedDatabase,
  seeded,
  sessionId,
  sqliteServices,
  tempDir,
  turn,
  write,
} from "./sqlite.testing.ts";

/** A checkout whose `app` source is `app.db` in it, with DataQueries over it. */
const withApp = <A, E>(
  body: (queries: DataQueries["Service"], file: string) => Effect.Effect<A, E>
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const checkout = yield* tempDir("sq-query-");
        const file = join(checkout, "app.db");
        seedDatabase(file);
        write(checkout, ".env", "DATABASE_URL=file:./app.db\n");

        return yield* Effect.gen(function* () {
          yield* seeded(checkout);

          return yield* body(yield* DataQueries, file);
        }).pipe(Effect.provide(sqliteServices(checkout)));
      })
    )
  );

const agent = { sessionId, source: "app", tool: "query", turn } as const;

test("an agent query reads a Local file without approval, capped at 200 rows, with exact values", () =>
  withApp((queries) =>
    Effect.gen(function* () {
      const result = yield* queries.query({
        ...agent,
        sql: "SELECT id, big, raw, body, id AS id FROM items ORDER BY id",
      });

      expect(result.truncated).toBe(true);
      expect(result.columns.map((column) => [column.name, column.type])).toEqual([
        ["id", "integer"],
        ["big", "integer"],
        ["raw", "blob"],
        ["body", "text"],
        ["id", "integer"],
      ]);
      expect(result.rows[0]!.slice(0, 3)).toEqual([
        1,
        DataValueTags.cases.BigInt.make({ value: "9007199254740993" }),
        DataValueTags.cases.Bytes.make({ length: 3, base64: "AQIB" }),
      ]);
      expect(Predicate.isTagged(result.rows[0]![3], "Truncated")).toBe(true);
      expect(result.rows[0]![3]).toMatchObject({ bytes: 20000 });

      const ids = yield* queries.query({ ...agent, sql: "SELECT id FROM items ORDER BY id" });

      expect([ids.returned, ids.truncated, ids.rows.at(-1)]).toEqual([200, true, [200]]);
    })
  ));

test("the database enforces read-only: every job's handle refuses writes", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const file = join(yield* tempDir("sq-ro-"), "app.db");
        {
          using fixture = new Database(file);

          fixture.exec("CREATE TABLE items(id INTEGER PRIMARY KEY); INSERT INTO items VALUES (1)");
        }

        using db = openReadOnly(file);

        expect(() => db.run("DELETE FROM items")).toThrow(
          expect.objectContaining({ code: "SQLITE_READONLY" })
        );
        expect(db.query("SELECT CAST(id AS TEXT) AS id FROM items").all()).toEqual([{ id: "1" }]);
      })
    )
  ));

test("a write that starts with a read keyword is refused as a write", () =>
  withApp((queries, file) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        queries.query({
          ...agent,
          sql: "WITH one AS (SELECT 1) INSERT INTO items (name) SELECT 'sneaky' FROM one",
        })
      );

      expect(error).toMatchObject({ code: "E-DATA-READ-ONLY" });
      expect(rowCount(file)).toBe(300);
    })
  ));

test.each([
  ["VACUUM INTO a new file", (dir: string) => `VACUUM INTO '${join(dir, "copy.db")}'`],
  ["a second statement", () => "SELECT 1; DELETE FROM items"],
  ["ATTACH", (dir: string) => `ATTACH DATABASE '${join(dir, "other.db")}' AS other`],
])("query refuses %s before it runs", (_name, sql) =>
  withApp((queries, file) =>
    Effect.gen(function* () {
      const dir = join(file, "..");
      const error = yield* Effect.flip(queries.query({ ...agent, sql: sql(dir) }));

      expect(error).toMatchObject({ code: "E-DATA-READ-ONLY" });
      expect(rowCount(file)).toBe(300);
      expect(existsSync(join(dir, "copy.db")) || existsSync(join(dir, "other.db"))).toBe(false);
    })
  )
);

test("execute and grid edits are refused for SQLite with a typed reason, and nothing changes", () =>
  withApp((queries, file) =>
    Effect.gen(function* () {
      const execute = yield* Effect.flip(
        queries.execute({
          sessionId,
          source: "app",
          tool: "execute",
          turn,
          sql: "DELETE FROM items",
          reason: "Clear the table",
        })
      );

      const edits = yield* Effect.flip(
        queries.commitEdits({
          sessionId,
          source: "app",
          table: { schema: "main", name: "items" },
          primaryKey: ["id"],
          edits: [{ key: [1], column: "name", before: "item 1", value: "renamed" }],
        })
      );

      for (const error of [execute, edits]) {
        expect(error).toBeInstanceOf(DataError);
        expect(error).toMatchObject({ code: "E-DATA-READ-ONLY" });
        expect(error.message).toBe("SQLite data sources are read-only in Polaris.");
      }

      expect(rowCount(file)).toBe(300);
    })
  ));

test("describe reads the schema tree and a table's keys, foreign keys and indexes", () =>
  withApp((queries) =>
    Effect.gen(function* () {
      const tree = yield* queries.describe({ ...agent, tool: "describe" });

      if (!(tree instanceof SchemaTree)) throw new Error("expected a schema tree");
      const main = tree.schemas[0]!;

      expect(tree.schemas.map((schema) => schema.name)).toEqual(["main"]);
      expect(main.tables.map((table) => [table.name, table.columnCount])).toEqual([
        ["items", 5],
        ["notes", 3],
      ]);
      expect(main.views.map((view) => view.name)).toEqual(["item_names"]);

      const notes = yield* queries.describe({
        ...agent,
        tool: "describe",
        table: '"main"."notes"',
        sample: 2,
      });

      if (!(notes instanceof TableDetail)) throw new Error("expected a table");

      expect(notes.primaryKey).toEqual(["id"]);
      expect(notes.columns.find((column) => column.name === "item_id")?.fk).toEqual({
        schema: "main",
        table: "items",
        column: "id",
      });
      expect(notes.columns.find((column) => column.name === "text")?.default).toBe("'none'");
      expect(notes.sample?.columns.map((column) => column.name)).toEqual(["id", "item_id", "text"]);

      const items = yield* queries.describe({ ...agent, tool: "describe", table: "items" });

      if (!(items instanceof TableDetail)) throw new Error("expected a table");

      expect(items.indexes.map((index) => [index.name, index.columns, index.unique])).toEqual([
        ["items_name", ["name"], true],
      ]);

      const missing = yield* Effect.flip(
        queries.describe({ ...agent, tool: "describe", table: '"other"."notes"' })
      );

      expect(missing).toMatchObject({ code: "E-DATA-SQL" });
    })
  ));

const describeName = (table: string) => {
  using db = new Database(":memory:");

  db.exec("CREATE TABLE notes(id INTEGER PRIMARY KEY)");

  return runCatalog(db, { kind: "catalog", file: ":memory:", table, detail: false }).relations.map(
    (relation) => relation.name
  );
};

test.each(['"main"."notes"', '"notes"', 'main."notes"', "MAIN.notes"])(
  "describe finds a table named as the Desktop App and agents quote it: %s",
  (table) => expect(describeName(table)).toEqual(["notes"])
);

test.each(['"other"."notes"', '"main"."notes"x', '"main".', '"notes'])(
  "describe refuses a name that isn't one of this file's tables: %s",
  (table) => expect(describeName(table)).toEqual([])
);

test(
  "a runaway query is stopped at its deadline",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* tempDir("sq-timeout-");
          const file = join(dir, "app.db");
          seedDatabase(file);

          // The query never ends by itself: an answer at all means the deadline stopped it.
          const error = yield* Effect.flip(
            sqliteRead(file, {
              sql: "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c",
              limit: 1,
              timeoutMs: 500,
            })
          );

          expect(error).toMatchObject({ code: "E-DATA-TIMEOUT" });
        })
      )
    ),
  60_000
);

test("a stale SQLite view does not break unrelated aliases (ENG-1643)", () =>
  withApp((queries, file) =>
    Effect.gen(function* () {
      {
        using db = new Database(file);
        db.exec(`CREATE VIEW retired AS SELECT id FROM removed_table;
          CREATE VIEW active_items AS SELECT id AS retired FROM items;`);
      }

      for (const sql of [
        "SELECT id AS retired FROM items WHERE id = 7",
        "SELECT id 'retired' FROM items WHERE id = 7",
        "SELECT retired.id FROM items AS retired WHERE id = 7",
        "SELECT retired FROM active_items WHERE retired = 7",
      ]) {
        const result = yield* queries.query({ ...agent, sql });
        expect(result.rows, sql).toEqual([[7]]);
      }

      const stale = yield* Effect.flip(queries.query({ ...agent, sql: "SELECT * FROM retired" }));
      expect(stale).toMatchObject({ code: "E-DATA-SQL" });
    })
  ));

test("a SQLite read with unavailable source columns hides even plain agent results (ENG-1643)", () =>
  withApp((queries, file) =>
    Effect.gen(function* () {
      {
        using db = new Database(file);
        // A table with this name shadows the table-valued metadata pragma, not the actual read.
        db.exec("CREATE TABLE pragma_table_xinfo(name)");
      }

      const sql = "SELECT id FROM main.items WHERE id = 7";
      const own = yield* queries.query({ sessionId, source: "app", sql });
      expect(own.rows).toEqual([[7]]);

      const result = yield* queries.query({ ...agent, sql });
      expect(result.rows).toEqual([["[redacted]"]]);
    })
  ));

const CATALOG_READS = [
  {
    sql: `SELECT id, c.email, l.total FROM read_catalog c JOIN read_labels l USING (id)`,
    row: [7, "a@example.test", 40],
  },
  {
    sql: `SELECT id, c.email, l.total FROM read_catalog c NATURAL JOIN read_labels l`,
    row: [7, "a@example.test", 40],
  },
  {
    sql: `SELECT c.id + 1 AS next_id, 'x' AS label, 1 AS one, length(email) AS size,
        coalesce(name, '') AS item_name, coalesce(recovery_code, '') AS internal_name,
        length(recovery_code) AS internal_size, l.total * 2 AS doubled
      FROM read_catalog c JOIN read_labels l ON c.id = l.id`,
    row: [8, "x", 1, 14, "", "[redacted]", "[redacted]", 80],
  },
  {
    sql: `SELECT count(*) > 0 AS has_rows, count(DISTINCT email) AS addresses,
        min(email) AS first_address, max(email) AS last_address,
        count(DISTINCT recovery_code) AS internal_count, min(recovery_code) AS internal_min
      FROM read_catalog`,
    row: [1, 1, "a@example.test", "a@example.test", "[redacted]", "[redacted]"],
  },
  {
    sql: `SELECT date(created_at) AS day, strftime('%Y-%m', created_at) AS month,
        date(recovery_code) AS internal_day, strftime('%Y-%m', recovery_code) AS internal_month
      FROM read_catalog`,
    row: ["2026-01-02", "2026-01", "[redacted]", "[redacted]"],
  },
  {
    sql: `SELECT CASE WHEN id > 0 THEN 'yes' ELSE 'no' END AS enabled,
        CASE WHEN id BETWEEN 1 AND 9 AND email LIKE '%@example.test' THEN CAST(id AS TEXT) END AS display,
        CASE WHEN recovery_code IS NOT NULL THEN 'yes' ELSE 'no' END AS internal_enabled,
        CAST(recovery_code AS TEXT) AS internal_display
      FROM read_catalog`,
    row: ["yes", "7", "[redacted]", "[redacted]"],
  },
  {
    sql: `SELECT row_number() OVER (ORDER BY id) AS position, max(id) OVER () AS last_id,
        row_number() OVER (PARTITION BY recovery_code ORDER BY id) AS internal_position
      FROM read_catalog`,
    row: [1, 7, "[redacted]"],
  },
  {
    sql: `SELECT (SELECT count(*) FROM read_labels l WHERE l.id = c.id) AS matches,
        EXISTS (SELECT * FROM read_labels l WHERE l.id = c.id) AS has_label
      FROM read_catalog c`,
    row: [1, 1],
  },
  {
    sql: `SELECT c.email,
        (SELECT count(*) FROM read_labels l WHERE l.id = c.id AND c.recovery_code IS NOT NULL) AS internal_matches,
        EXISTS (SELECT 1 FROM read_labels l WHERE l.id = c.id AND c.recovery_code IS NOT NULL) AS internal_label
      FROM read_catalog c`,
    row: ["[redacted]", "[redacted]", "[redacted]"],
  },
  {
    sql: `SELECT rowid AS row_key, email, recovery_code AS internal_value FROM read_catalog`,
    row: [1, "a@example.test", "[redacted]"],
  },
  {
    sql: `SELECT name, type FROM pragma_table_info('read_catalog') WHERE name = 'email'`,
    row: ["email", "TEXT"],
  },
];

test("SQLite agent reads show proved expressions and metadata in a mixed-sensitivity catalog (ENG-1643)", () =>
  withApp((queries, file) =>
    Effect.gen(function* () {
      {
        using db = new Database(file);
        db.exec(`CREATE TABLE read_catalog(id INTEGER, email TEXT, name TEXT, created_at TEXT, recovery_code TEXT);
          INSERT INTO read_catalog VALUES (7, 'a@example.test', NULL, '2026-01-02', '2026-02-08');
          CREATE TABLE read_labels(id INTEGER, total INTEGER);
          INSERT INTO read_labels VALUES (7, 40);`);
      }

      for (const { sql, row } of CATALOG_READS) {
        const result = yield* queries.query({ ...agent, sql });
        expect(result, sql).toMatchObject({ rows: [row], credentialsHidden: true });
      }

      const plan = yield* queries.query({
        ...agent,
        sql: "EXPLAIN QUERY PLAN SELECT email FROM read_catalog WHERE id = 7",
      });

      expect(plan.credentialsHidden).toBe(true);
      expect(plan.rows).toEqual([
        [expect.any(Number), 0, expect.any(Number), expect.stringContaining("read_catalog")],
      ]);
      expect(plan.hiddenNote).toBeUndefined();
    })
  ));

test("SQLite agents can browse schema rows without reading hidden definition text (V-541)", () =>
  withApp((queries, file) =>
    Effect.gen(function* () {
      {
        using db = new Database(file);
        db.exec(`CREATE TABLE posts (created_at TEXT DEFAULT CURRENT_TIMESTAMP);
          CREATE TABLE users (password TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
          CREATE TABLE protected_settings (api_key TEXT DEFAULT 'fixture-default');`);
      }

      const read = (sql: string) =>
        Effect.map(queries.query({ ...agent, sql }), (result) => result.rows);

      const posts = "CREATE TABLE posts (created_at TEXT DEFAULT CURRENT_TIMESTAMP)";
      const users = "CREATE TABLE users (password TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)";

      const definitions = [
        ["posts", posts],
        ["protected_settings", "[redacted]"],
        ["users", users],
      ];

      const tables = yield* read("SELECT name, sql FROM sqlite_master WHERE type='table'");
      const chosen = definitions.map(([expected]) => tables.find(([name]) => name === expected));

      expect(chosen).toEqual(definitions);
      expect(
        yield* read(
          "SELECT name, sql FROM sqlite_schema WHERE type='table' ORDER BY name DESC LIMIT 2"
        )
      ).toEqual([
        ["users", users],
        ["protected_settings", "[redacted]"],
      ]);
      expect(yield* read("SELECT sql FROM sqlite_master WHERE name='posts'")).toEqual([[posts]]);
      expect(
        yield* read(`SELECT m.*, m.sql AS definition FROM main.sqlite_schema AS m
        WHERE m.name='posts'`)
      ).toEqual([["table", "posts", "posts", expect.any(Number), posts, posts]]);
      expect(
        yield* read(`SELECT main.sqlite_schema.sql AS definition FROM main.sqlite_schema
        WHERE name='posts'`)
      ).toEqual([[posts]]);
      expect(
        yield* read(`SELECT name, sql AS definition FROM sqlite_schema
        WHERE definition = '[redacted]' ORDER BY definition`)
      ).toEqual([["protected_settings", "[redacted]"]]);
      expect(
        yield* read(`SELECT name FROM sqlite_schema WHERE name IN ('posts', 'protected_settings', 'users')
          AND sql LIKE '%DEFAULT%' ORDER BY name`)
      ).toEqual([["posts"], ["users"]]);
      expect(
        yield* read(`SELECT name, length(sql) AS definition_length FROM sqlite_schema
        WHERE name='posts'`)
      ).toEqual([["posts", "[redacted]"]]);
      expect(
        yield* read(`WITH catalog AS (SELECT name, sql FROM sqlite_schema) SELECT name, sql
        FROM catalog WHERE name='posts'`)
      ).toEqual([["[redacted]", "[redacted]"]]);
    })
  ));

test("an agent's read hides a credential behind a union, an alias or a view; the user's own doesn't (V-310)", () =>
  withApp((queries, file) =>
    Effect.gen(function* () {
      const db = new Database(file);
      db.exec(`CREATE TABLE users (id INTEGER, email TEXT, password TEXT, distinctrow INTEGER);
        INSERT INTO users VALUES (1, 'a@example.test', 'hunter2-S3CRET', 7);
        CREATE VIEW leaky AS SELECT id, password AS p FROM users;`);
      db.close();

      const rows = (sql: string) => Effect.map(queries.query({ ...agent, sql }), (r) => r.rows);

      for (const sql of [
        "SELECT email FROM users WHERE 0 UNION ALL SELECT password FROM users",
        "SELECT x.p FROM (SELECT password/**/p FROM users) x",
        "SELECT CASE WHEN 1 THEN password END id FROM users",
        "SELECT p FROM leaky",
        `SELECT p FROM "main".'leaky'`,
        "SELECT p FROM ((leaky))",
        "SELECT p FROM items i, [leaky] AS l WHERE i.id = 1",
        "SELECT p FROM items i JOIN `leaky` ON i.id = 1",
        "SELECT p || '' AS id FROM leaky",
        "SELECT '' AS a, '' AS b, '' AS c, 0 AS d WHERE 0 UNION ALL SELECT * FROM 'users'",
      ])
        expect(JSON.stringify(yield* rows(sql)), sql).not.toContain("hunter2");

      expect(yield* rows("SELECT id, email FROM users WHERE password <> ''")).toEqual([
        [1, "a@example.test"],
      ]);

      expect(yield* rows("SELECT u.email FROM users AS 'u'")).toEqual([["a@example.test"]]);
      expect(yield* rows("SELECT distinctrow AS number FROM users")).toEqual([[7]]);
      expect(
        yield* rows("SELECT email, EXISTS (SELECT * FROM users) AS present FROM users")
      ).toEqual([["a@example.test", 1]]);
      expect(
        yield* rows("SELECT email, (SELECT n.* FROM (SELECT 1 AS id) n) AS local_id FROM users")
      ).toEqual([["a@example.test", 1]]);
      expect(yield* rows("SELECT count(*) AS n, max(email) AS e FROM users")).toEqual([
        [1, "a@example.test"],
      ]);
      expect(
        yield* rows("SELECT * FROM item_names WHERE name = 'item 1' UNION ALL SELECT 'x' AS name")
      ).toEqual([["item 1"], ["x"]]);

      const computed = yield* queries.query({
        ...agent,
        sql: "SELECT id, unicode(email) AS first_code FROM users",
      });

      expect(computed.rows).toEqual([[1, "[redacted]"]]);
      expect(computed.hiddenNote).toContain("Select the columns you need directly");

      for (const sql of [
        "SELECT x FROM (SELECT 7 AS x) a NATURAL JOIN (SELECT 7 AS x) b",
        "SELECT x FROM (SELECT 7 AS x) a JOIN (SELECT 7 AS x) b USING (x)",
        "SELECT max(n) OVER () FROM (SELECT 7 AS n)",
        "WITH RECURSIVE c(n) AS (SELECT 6 UNION ALL SELECT n + 1 FROM c WHERE n < 7) SELECT max(n) FROM c",
        'SELECT "Ä" FROM (SELECT 7 AS "Ä")',
      ])
        expect(yield* rows(sql), sql).toEqual([[7]]);

      const explained = yield* queries.query({ ...agent, sql: "EXPLAIN SELECT 7" });
      expect(explained.rows.length).toBeGreaterThan(0);
      expect(explained.hiddenNote).toBeUndefined();
      expect(yield* rows("SELECT name FROM pragma_table_info('items') WHERE name = 'id'")).toEqual([
        ["id"],
      ]);

      const described = yield* queries.describe({
        ...agent,
        tool: "describe",
        table: "leaky",
        sample: 1,
      });

      expect(JSON.stringify(described)).not.toContain("hunter2");

      const own = yield* queries.query({ sessionId, source: "app", sql: "SELECT p FROM leaky" });
      expect(own.rows).toEqual([["hunter2-S3CRET"]]);
    })
  ));

test("an agent's failed read quotes no row, in its answer or the Query Log; the user's own does", () =>
  withApp((queries, file) =>
    Effect.gen(function* () {
      {
        using db = new Database(file);

        db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, password TEXT);
          INSERT INTO users VALUES (1, 'hunter2');
          CREATE VIRTUAL TABLE pages USING fts5(body);
          INSERT INTO pages VALUES ('text');`);
      }

      const message = (sql: string) =>
        Effect.map(Effect.flip(queries.query({ ...agent, sql })), (error) =>
          error instanceof DataError ? error.message : "not a Data error"
        );

      const path = "SELECT json_extract('{}', password) FROM users";

      for (const sql of [
        path,
        "SELECT * FROM pages WHERE pages MATCH (SELECT password || ':b' FROM users)",
      ])
        expect(yield* message(sql)).toStartWith("A function or match in this statement failed");

      const { entries } = yield* queries.pageLog({ sessionId });
      expect(entries.map((entry) => entry.state)).toEqual(["failed", "failed"]);
      expect(JSON.stringify(entries)).not.toContain("hunter2");

      expect(yield* message("SELECT json_extract(password, '$') FROM users")).toBe(
        "malformed JSON"
      );
      expect(yield* message("SELECT nope FROM users")).toBe("no such column: nope");
      expect(yield* message("SELECT * FROM nope")).toBe("no such table: nope");
      expect(yield* message("SELECT 1 FROMM x")).toBe('near "x": syntax error');

      const own = yield* Effect.flip(queries.query({ sessionId, source: "app", sql: path }));
      expect(own).toMatchObject({ message: "bad JSON path: 'hunter2'" });
    })
  ));
