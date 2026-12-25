/** Opt-in: on a real server, a call is followed from every clause, in a statement, a view and a function. */
import { expect, test } from "bun:test";
import type { SQL } from "bun";
import type { DataError } from "@polaris/protocol";
import { executeRead } from "./execution.ts";
import { mysqlVersion } from "./mysqlCatalogFacts.ts";
import { DataPools } from "./pools.ts";
import type { ResolvedSource } from "./schemaCatalog.ts";
import { disposable } from "./schemaCatalog.real.testing.ts";
import { CLAUSES, CLAUSE_TABLES, MYSQL_STATEMENTS, QUALIFY } from "./selectClauses.testing.ts";
import { notStored } from "./storedCalls.ts";

const pg = process.env.POLARIS_TEST_PG_URL;

const mysql = process.env.POLARIS_TEST_MYSQL_URL;

const DETERMINISTIC = "DETERMINISTIC READS SQL DATA SQL SECURITY INVOKER";

const REFUSED = "Polaris only shows known schema facts from database catalogs to agents.";

/** What an agent's read ends in: "rows", or the error's message. */
const readerOf =
  (pools: DataPools, { source, connection }: ResolvedSource) =>
  (sql: string) =>
    executeRead(
      pools,
      { source, connection, sql, limit: 10, redact: true },
      AbortSignal.timeout(30_000)
    ).then(
      () => "rows",
      (error: DataError) => error.message
    );

type Read = ReturnType<typeof readerOf>;

const withTables = (
  engine: "postgres" | "mysql",
  url: string,
  functions: ReadonlyArray<string>,
  work: (read: Read, db: SQL) => Promise<void>
) =>
  disposable(engine, url, async (db, resolved) => {
    const pools = new DataPools();

    try {
      for (const sql of [...CLAUSE_TABLES[engine], ...functions]) await db.unsafe(sql);
      await db.unsafe("INSERT INTO sc_orders VALUES (1, 40), (2, 0)");
      await db.unsafe("INSERT INTO sc_items VALUES (1, 5), (2, 6)");
      await work(readerOf(pools, resolved), db);
    } finally {
      await pools.close();
    }
  });

/** `sc_reads` reads a catalog, and `sc_plain` answers the same without one. */
const FUNCTIONS = {
  mysql: [
    `CREATE FUNCTION sc_reads() RETURNS int ${DETERMINISTIC}
      RETURN (SELECT count(*) * 0 + 1 FROM information_schema.COLUMN_STATISTICS)`,
    `CREATE FUNCTION sc_plain() RETURNS int ${DETERMINISTIC} RETURN 1`,
  ],
  postgres: [
    "CREATE FUNCTION sc_reads() RETURNS int LANGUAGE sql STABLE AS 'SELECT (count(*) * 0 + 1)::int FROM pg_stats'",
    "CREATE FUNCTION sc_plain() RETURNS int LANGUAGE sql STABLE AS 'SELECT 1'",
  ],
};

/** The same statement in a view and in a function's body. */
const wrapped = (engine: "postgres" | "mysql", sql: string) => ({
  view: `CREATE VIEW sc_view AS ${sql}`,
  body:
    engine === "mysql"
      ? `CREATE FUNCTION sc_body() RETURNS int ${DETERMINISTIC} RETURN (SELECT count(*) FROM (${sql}) AS b)`
      : `CREATE FUNCTION sc_body() RETURNS bigint LANGUAGE sql STABLE AS $body$ SELECT count(*) FROM (${sql}) AS b $body$`,
});

const inEachPlace = async (read: Read, db: SQL, engine: "postgres" | "mysql", sql: string) => {
  const { view, body } = wrapped(engine, sql);

  try {
    await db.unsafe(view);
    await db.unsafe(body);

    return [
      await read(sql),
      await read("SELECT count(*) AS n FROM sc_view"),
      await read("SELECT sc_body() AS n"),
    ];
  } finally {
    await db.unsafe("DROP FUNCTION IF EXISTS sc_body");
    await db.unsafe("DROP VIEW IF EXISTS sc_view");
  }
};

const versionOf = async (db: SQL) => {
  const [row] = await db.unsafe<Array<{ version: string }>>(
    "SELECT CAST(VERSION() AS CHAR) AS version"
  );

  return mysqlVersion(row!.version)!;
};

const PLAIN = ["rows", "rows", "rows"];

const CATALOG = [REFUSED, REFUSED, REFUSED];

for (const [engine, url] of [
  ["mysql", mysql],
  ["postgres", pg],
] as const)
  test.skipIf(!url)(
    `${engine} follows a call from every clause of a statement, a view and a function`,
    async () => {
      await withTables(engine, url!, FUNCTIONS[engine], async (read, db) => {
        const version = engine === "mysql" ? await versionOf(db) : Infinity;
        const clauses = CLAUSES[engine].filter(([, , since = 0]) => version >= since);
        const answers: Record<string, string[][]> = {};

        for (const [name, sql] of clauses)
          answers[name] = [
            await inEachPlace(read, db, engine, sql.replaceAll("F()", "sc_plain()")),
            await inEachPlace(read, db, engine, sql.replaceAll("F()", "sc_reads()")),
          ];

        expect(answers).toEqual(
          Object.fromEntries(clauses.map(([name]) => [name, [PLAIN, CATALOG]]))
        );
      });
    },
    120_000
  );

test.skipIf(!mysql)("MySQL follows a call from VALUES, TABLE and QUALIFY", async () => {
  await withTables("mysql", mysql!, FUNCTIONS.mysql, async (read, db) => {
    const version = await versionOf(db);

    for (const [name, sql] of MYSQL_STATEMENTS.filter(([, , since = 0]) => version >= since)) {
      expect(await read(sql.replaceAll("F()", "sc_plain()")), name).toBe("rows");
      expect(await read(sql.replaceAll("F()", "sc_reads()")), name).toBe(REFUSED);
    }

    // The optimizer that runs QUALIFY is off by default, so only the refusal is seen here.
    for (const sql of version >= 80_400 ? QUALIFY : [])
      expect(await read(sql.replaceAll("F()", "sc_reads()")), sql).toBe(REFUSED);
  });
});

test.skipIf(!mysql)(
  "MySQL runs a function written with its types and older built-ins",
  async () => {
    const functions = [
      `CREATE FUNCTION sc_types(a FIXED(10, 2)) RETURNS FIXED(10, 2) ${DETERMINISTIC}
      BEGIN DECLARE b FIXED(10, 2) DEFAULT a; RETURN b; END`,
      `CREATE FUNCTION sc_hash() RETURNS varchar(64) ${DETERMINISTIC} RETURN SHA2('a', 256)`,
    ];

    await withTables("mysql", mysql!, functions, async (read, db) => {
      expect(await read("SELECT sc_types(1.5), sc_hash()")).toBe("rows");

      if ((await versionOf(db)) >= 90_000) return;
      await db.unsafe(
        `CREATE FUNCTION sc_sha() RETURNS varchar(40) ${DETERMINISTIC} RETURN SHA('a')`
      );
      expect(await read("SELECT sc_sha()")).toBe("rows");
    });
  }
);

/** MySQL's "there is no such function", with or without its note on a space before the bracket. */
const NO_FUNCTION = new Set([1305, 1630]);

test.skipIf(!mysql)(
  "MySQL never takes a listed name, unquoted, for a stored function's",
  async () => {
    await disposable("mysql", mysql!, async (db) => {
      const reached: string[] = [];

      for (const name of notStored(await versionOf(db)))
        for (const args of ["", "1", "1, 1"]) {
          const failed = await db.unsafe(`SELECT ${name}(${args}) LIMIT 0`).then(
            () => undefined,
            (error: { errno: number }) => error.errno
          );

          if (failed !== undefined && NO_FUNCTION.has(failed)) reached.push(name);
        }

      expect(reached).toEqual([]);
    });
  },
  60_000
);
