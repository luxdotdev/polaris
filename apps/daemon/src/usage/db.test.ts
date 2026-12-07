import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { openUsageDb } from "./db.ts";
import { limitHistory } from "./limitHistory.ts";

test("opening the old cache drops the old limit keys and keeps token history", () => {
  const root = newTempDir("usage-db-", { short: true });
  const path = join(root, "usage.sqlite");

  try {
    const legacy = new Database(path);
    legacy.run(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta VALUES ('schema', '2');
      CREATE TABLE usage (id INTEGER PRIMARY KEY, output INTEGER NOT NULL);
      INSERT INTO usage VALUES (1, 63);
      CREATE TABLE plan_limits (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      INSERT INTO plan_limits VALUES ('claude-weekly', '{}');
      CREATE TABLE plan_limit_history (key TEXT, observed INTEGER, used REAL, resets INTEGER);
      INSERT INTO plan_limit_history VALUES ('claude-weekly', 100, 15, 200);
    `);
    legacy.close();

    using db = openUsageDb(path);

    expect(db.query("SELECT output FROM usage").all()).toEqual([{ output: 63 }]);
    expect(db.query("SELECT key FROM plan_limits").all()).toEqual([]);
    expect(limitHistory(db).readings("claude-weekly", 0)).toEqual([]);
  } finally {
    removeTempDir(root);
  }
});
