import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { runRead } from "./jobs.ts";

const read = (db: Database, sql: string) =>
  runRead(db, { kind: "read", file: ":memory:", params: [], limit: 30, sql, relations: true });

test.each([
  ["CREATE TABLE settings (password TEXT DEFAULT 'fixture-label')", "settings"],
  ["CREATE TABLE settings (api_key INTEGER DEFAULT 27)", "settings"],
  ["CREATE TABLE settings (password TEXT DEFAULT (upper('fixture-label')))", "settings"],
  ["CREATE TABLE settings (password TEXT /* fixture annotation */)", "settings"],
  ["CREATE TABLE settings (password TEXT DEFAULT (strftime('fixture-text','now')))", "settings"],
])("masks just the definition of %s", (ddl, name) => {
  using db = new Database(":memory:");
  db.exec(ddl);

  expect(read(db, "SELECT name, sql FROM sqlite_schema WHERE type='table'").rows).toEqual([
    [name, "[redacted]"],
  ]);
});

test.each([
  "SELECT ('table', 'notes', 'notes', 2, 'x') IN 'sqlite_master'",
  "SELECT ('table', 'notes', 'notes', 2, 'x') IN main.'SQLITE_schema'",
  "SELECT (0, 'body', 'TEXT', 0, 'x', 0) IN 'pragma_table_info'('notes')",
])("a string that names a catalog is refused: %s", (sql) => {
  using db = new Database(":memory:");
  db.exec("CREATE TABLE notes (body TEXT)");

  expect(() => read(db, sql)).toThrow("Polaris only shows known schema facts");
});

test("a string beside IN's list or in a value stays a string", () => {
  using db = new Database(":memory:");

  expect(read(db, "SELECT 'sqlite_master' IN ('sqlite_master', 'x') AS listed").rows).toEqual([
    [1],
  ]);
});

test("catalog displays harmless defaults even beside a credential column", () => {
  using db = new Database(":memory:");
  db.exec(`CREATE TABLE users (password TEXT, active BOOLEAN DEFAULT TRUE, state INT DEFAULT 1,
    score INT DEFAULT 0, missing TEXT DEFAULT NULL, empty TEXT DEFAULT '',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP, day TEXT DEFAULT CURRENT_DATE,
    clock TEXT DEFAULT CURRENT_TIME, created TEXT DEFAULT (datetime('now')),
    stamp TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')));`);

  expect(read(db, "SELECT sql FROM sqlite_master WHERE name='users'").rows).toEqual([
    [expect.stringContaining("stamp TEXT DEFAULT (strftime('[redacted]','[redacted]'))")],
  ]);
});

test("catalog shows ordinary indexes, views and triggers and hides sensitive definitions with literals", () => {
  using db = new Database(":memory:");
  db.exec(`CREATE TABLE notes (body TEXT, password TEXT);
    CREATE INDEX notes_body ON notes (body);
    CREATE INDEX notes_password ON notes (password);
    CREATE VIEW sample AS SELECT 'draft' AS state FROM notes;
    CREATE VIEW sample_password AS SELECT password || 'fixture-label' FROM notes;
    CREATE TRIGGER note_added AFTER INSERT ON notes BEGIN UPDATE notes SET body='draft'; END;
    CREATE TRIGGER credential_reset AFTER INSERT ON notes BEGIN UPDATE notes SET password=27; END;`);

  expect(
    read(db, "SELECT type, name, sql FROM sqlite_schema WHERE type <> 'table' ORDER BY name").rows
  ).toEqual([
    ["trigger", "credential_reset", "[redacted]"],
    [
      "trigger",
      "note_added",
      "CREATE TRIGGER note_added AFTER INSERT ON notes BEGIN UPDATE notes SET body='[redacted]'; END",
    ],
    ["index", "notes_body", "CREATE INDEX notes_body ON notes (body)"],
    ["index", "notes_password", "CREATE INDEX notes_password ON notes (password)"],
    ["view", "sample", "CREATE VIEW sample AS SELECT '[redacted]' AS state FROM notes"],
    ["view", "sample_password", "[redacted]"],
  ]);
});

test("classifies the stored definition before display clipping", () => {
  using db = new Database(":memory:");
  const long = "p".repeat(12_000);
  db.exec(`CREATE TABLE notes (title TEXT DEFAULT '${long}');
    CREATE TABLE settings (title TEXT DEFAULT '${long}', password INT DEFAULT 27);`);
  const result = read(db, "SELECT name, sql FROM sqlite_schema ORDER BY name");

  expect(result.rows).toEqual([
    ["notes", "CREATE TABLE notes (title TEXT DEFAULT '[redacted]')"],
    ["settings", "[redacted]"],
  ]);
  expect(result.clipped).toEqual([]);
});
