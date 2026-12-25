import { SQL } from "bun";
import { expect, test } from "bun:test";
import mysql from "./fixtures/catalog-mysql84.json";
import policy from "./fixtures/catalog-policy.json";
import postgres from "./fixtures/catalog-postgres17.json";
import { mysqlCatalogColumns } from "./mysqlCatalogFacts.ts";
import { allowedPostgresCatalogFunction, postgresCatalogColumns } from "./postgresCatalogFacts.ts";

interface ColumnName {
  schema: string;
  relation: string;
  column: string | null;
}

type Relations = Readonly<Record<string, string>>;

function inventory(rows: readonly ColumnName[]) {
  const relations = new Map<string, string[]>();

  for (const { schema, relation, column } of rows) {
    const name = `${schema}.${relation}`;
    const columns = relations.get(name) ?? [];

    if (column !== null) columns.push(column);
    relations.set(name, columns);
  }

  return Object.fromEntries(
    [...relations].map(([name, columns]) => [name, columns.sort().join(" ")])
  );
}

const unknownName = "polaris_unlisted_catalog_identifier";

function expectRelationPolicy(
  relations: Relations,
  expected: Relations,
  catalogColumns: typeof postgresCatalogColumns | typeof mysqlCatalogColumns
) {
  const actual = new Map<string, string>();
  const schemas = new Set<string>();

  for (const [name, columns] of Object.entries(relations)) {
    const delimiter = name.indexOf(".");
    const schema = name.slice(0, delimiter);
    const relation = name.slice(delimiter + 1);
    const allowed = catalogColumns(schema, relation);

    schemas.add(schema);

    if (allowed === undefined) continue;
    const available = new Set(columns.split(" "));

    expect(
      allowed.filter((column) => !available.has(column)),
      name
    ).toEqual([]);
    actual.set(name, allowed.join(" "));
  }

  expect(Object.fromEntries(actual)).toEqual(expected);

  for (const schema of schemas) expect(catalogColumns(schema, unknownName)).toBeUndefined();
  expect(catalogColumns(unknownName, "columns")).toBeUndefined();
}

test("Postgres: only reviewed system relations and columns are allowed", () => {
  expectRelationPolicy(postgres.relations, policy.postgres.relations, postgresCatalogColumns);
});

test("MySQL: only reviewed system relations and columns are allowed", () => {
  expectRelationPolicy(mysql.relations, policy.mysql.relations, mysqlCatalogColumns);
});

test("Postgres: only reviewed routine names pass the catalog allowlist", () => {
  const allowed = postgres.functions.filter((name) =>
    allowedPostgresCatalogFunction(name.slice(name.indexOf(".") + 1))
  );

  expect(allowed).toEqual(policy.postgres.functions);
  expect(allowedPostgresCatalogFunction(unknownName)).toBe(false);
});

const postgresUrl = process.env.POLARIS_TEST_CATALOG_PG_URL;

const mysqlUrl = process.env.POLARIS_TEST_CATALOG_MYSQL_URL;

// These opt-in checks only read catalog identifiers, never data from the enumerated objects.
test.skipIf(!postgresUrl)(
  `Postgres ${postgres.version}: catalog metadata matches the fixture`,
  async () => {
    await using db = new SQL({ url: postgresUrl!, max: 1 });

    const [server] = await db<Array<{ version: string }>>`
      SELECT current_setting('server_version') AS version`;

    expect(server?.version).toMatch(/^17\./);

    const columns = await db<ColumnName[]>`
      SELECT n.nspname AS schema, c.relname AS relation, a.attname AS column
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND NOT a.attisdropped
      WHERE n.nspname IN ('information_schema', 'pg_catalog', 'pg_toast')
        OR n.nspname ~ '^pg_toast_temp_[0-9]+$'`;

    const routines = await db<Array<{ schema: string; name: string }>>`
      SELECT DISTINCT n.nspname AS schema, p.proname AS name
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'information_schema'
        OR (n.nspname = 'pg_catalog' AND (p.provolatile <> 'i' OR p.proretset))`;

    expect(inventory(columns)).toEqual(postgres.relations);
    expect(routines.map(({ schema, name }) => `${schema}.${name}`).sort()).toEqual(
      postgres.functions
    );
  }
);

test.skipIf(!mysqlUrl)(`MySQL ${mysql.version}: catalog metadata matches the fixture`, async () => {
  await using db = new SQL({ url: mysqlUrl!, max: 1, allowPublicKeyRetrieval: true });

  const [server] = await db<Array<{ version: string }>>`
    SELECT CAST(VERSION() AS CHAR) AS version`;

  expect(server?.version).toMatch(/^8\.4\./);

  const columns = await db<ColumnName[]>`
    SELECT t.TABLE_SCHEMA AS \`schema\`, t.TABLE_NAME AS relation, c.COLUMN_NAME AS \`column\`
    FROM information_schema.TABLES t
    LEFT JOIN information_schema.COLUMNS c
      ON c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME
    WHERE t.TABLE_SCHEMA IN ('information_schema', 'mysql', 'performance_schema', 'sys')`;

  expect(inventory(columns)).toEqual(mysql.relations);
});
