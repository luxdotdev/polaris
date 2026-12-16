import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";
import { join } from "node:path";
import * as oauth from "./oauth.ts";
import * as tables from "./schema.ts";

/** Every table, keyed as Better Auth's Drizzle adapter looks models up. */
export const schema = { ...tables, ...oauth };

export const openDatabase = (url: string, options: { max?: number } = {}) => {
  const client = new SQL(url, options);

  return { db: drizzle({ client, schema }), close: () => client.close() };
};

export type Database = ReturnType<typeof openDatabase>["db"];

/** Applies `drizzle/`'s migrations (or `MIGRATIONS_DIR`'s, in the image); safe on every start. */
export const migrateDatabase = (db: Database) =>
  migrate(db, {
    migrationsFolder: process.env["MIGRATIONS_DIR"] ?? join(import.meta.dir, "../../drizzle"),
  });
