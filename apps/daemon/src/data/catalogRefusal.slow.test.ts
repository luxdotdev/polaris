/** Opt-in: a read that reaches a catalog is refused the same, whether or not it would fail (V-560). */
import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { DataError } from "@polaris/protocol";
import { executeRead } from "./execution.ts";
import { DataPools } from "./pools.ts";
import { disposable } from "./schemaCatalog.real.testing.ts";

const pg = process.env.POLARIS_TEST_PG_URL;

const mysql = process.env.POLARIS_TEST_MYSQL_URL;

type Answer =
  | Awaited<ReturnType<typeof executeRead>>["rows"]
  | Pick<DataError, "code" | "message" | "fix">;

type Read = (sql: string) => Promise<Answer>;

const withDatabase = (
  engine: "postgres" | "mysql",
  url: string,
  setup: ReadonlyArray<string>,
  work: (read: Read, db: SQL) => Promise<void>
) =>
  disposable(engine, url, async (db, { source, connection }) => {
    const pools = new DataPools();

    /** The rows, or the error an agent reads. */
    const read: Read = (sql) =>
      executeRead(
        pools,
        { source, connection, sql, limit: 10, redact: true },
        AbortSignal.timeout(30_000)
      ).then(
        ({ rows }) => rows,
        (error: DataError) => ({ code: error.code, message: error.message, fix: error.fix })
      );

    try {
      for (const sql of setup) await db.unsafe(sql);
      await work(read, db);
    } finally {
      await pools.close();
    }
  });

const REFUSED: Pick<DataError, "code" | "message" | "fix"> = {
  code: "E-DATA-READ-ONLY",
  message: "Polaris only shows known schema facts from database catalogs to agents.",
  fix: "Select documented schema columns directly from a supported catalog, or use describe.",
};

const ORDERS = [
  "CREATE TABLE cr_orders (id int PRIMARY KEY, total int)",
  "INSERT INTO cr_orders VALUES (1, 40), (2, 0)",
  "CREATE VIEW cr_paid AS SELECT id, total FROM cr_orders",
];

const POSTGRES_READERS = [
  "CREATE VIEW cr_view AS SELECT 1 AS n FROM pg_catalog.pg_stats",
  "CREATE VIEW cr_nested AS SELECT n FROM cr_view",
  "CREATE MATERIALIZED VIEW cr_stored AS SELECT 1 AS n FROM pg_catalog.pg_stats",
  "CREATE FUNCTION cr_sql() RETURNS bigint LANGUAGE sql STABLE AS 'SELECT count(*) FROM pg_stats'",
  "CREATE FUNCTION cr_atomic() RETURNS bigint LANGUAGE sql STABLE BEGIN ATOMIC SELECT count(*) FROM pg_stats; END",
  `CREATE FUNCTION cr_procedural() RETURNS bigint LANGUAGE plpgsql STABLE AS
    'DECLARE n bigint; BEGIN SELECT count(*) INTO n FROM pg_catalog.pg_stats; RETURN n; END'`,
  `CREATE FUNCTION cr_dynamic() RETURNS bigint LANGUAGE plpgsql STABLE AS
    'DECLARE n bigint; BEGIN EXECUTE ''SELECT count(*) FROM pg_stats'' INTO n; RETURN n; END'`,
  // Planning alone runs an immutable one.
  "CREATE FUNCTION cr_early() RETURNS bigint LANGUAGE plpgsql IMMUTABLE AS 'BEGIN RETURN cr_dynamic(); END'",
  "CREATE FUNCTION cr_outer() RETURNS bigint LANGUAGE plpgsql STABLE AS 'BEGIN RETURN cr_procedural(); END'",
  "CREATE FUNCTION cr_by_view() RETURNS bigint LANGUAGE plpgsql STABLE AS 'BEGIN RETURN (SELECT count(*) FROM cr_nested); END'",
  "CREATE FUNCTION cr_by_stored() RETURNS bigint LANGUAGE plpgsql STABLE AS 'BEGIN RETURN (SELECT count(*) FROM cr_stored); END'",
  "CREATE VIEW cr_calls AS SELECT cr_procedural() AS n",
  "CREATE VIEW cr_calls_dynamic AS SELECT cr_dynamic() AS n",
  "CREATE VIEW cr_calls_early AS SELECT cr_early() AS n",
  "CREATE FUNCTION cr_pair(int, int) RETURNS bigint LANGUAGE plpgsql STABLE AS 'BEGIN RETURN cr_dynamic(); END'",
  "CREATE OPERATOR @@@ (LEFTARG = int, RIGHTARG = int, FUNCTION = cr_pair)",
  "CREATE FUNCTION cr_known(int) RETURNS boolean LANGUAGE plpgsql STABLE AS 'BEGIN RETURN cr_procedural() >= 0; END'",
  "CREATE DOMAIN cr_id AS int CHECK (cr_known(VALUE))",
  "CREATE FUNCTION cr_step(bigint, int) RETURNS bigint LANGUAGE plpgsql STABLE AS 'BEGIN RETURN cr_procedural(); END'",
  "CREATE AGGREGATE cr_gather(int) (SFUNC = cr_step, STYPE = bigint)",
];

/** What each reads, and nothing about what it holds. */
const POSTGRES_READS = [
  "SELECT count(n) AS n FROM cr_view",
  "SELECT count(n) AS n FROM cr_nested",
  "SELECT count(n) AS n FROM cr_stored",
  ..."sql atomic procedural dynamic early outer by_view by_stored"
    .split(" ")
    .map((name) => `SELECT cr_${name}() AS n`),
  "SELECT n FROM cr_calls",
  "SELECT n FROM cr_calls_dynamic",
  "SELECT n FROM cr_calls_early",
  "SELECT 1 @@@ 2 AS n",
  "SELECT 1::cr_id AS n",
  "SELECT cr_gather(id) AS n FROM cr_orders",
];

const failing = (sql: string) => `SELECT 1 / (n - n) FROM (${sql}) AS r`;

const BY_ZERO = { code: "E-DATA-SQL", message: "Division by zero (22012)" };

test.skipIf(!pg)(
  "PostgreSQL refuses a catalog behind a view or routine the same, failing or not (V-560)",
  async () => {
    await withDatabase("postgres", pg!, [...ORDERS, ...POSTGRES_READERS], async (read) => {
      for (const sql of POSTGRES_READS) {
        expect(await read(sql), sql).toEqual(REFUSED);
        expect(await read(failing(sql)), failing(sql)).toEqual(REFUSED);
      }
    });
  },
  60_000
);

const POSTGRES_ORDINARY = [
  "CREATE EXTENSION pg_trgm",
  "CREATE FUNCTION cr_total() RETURNS bigint LANGUAGE sql STABLE AS 'SELECT sum(total) FROM cr_orders'",
  "CREATE FUNCTION cr_share(int) RETURNS int LANGUAGE plpgsql STABLE AS 'BEGIN RETURN 40 / $1; END'",
  "CREATE FUNCTION cr_picks() RETURNS int LANGUAGE plpgsql STABLE AS 'DECLARE n int; BEGIN EXECUTE ''SELECT 7'' INTO n; RETURN n; END'",
  "CREATE FUNCTION cr_tables() RETURNS bigint LANGUAGE plpgsql STABLE AS 'DECLARE tables bigint := 3; BEGIN RETURN tables; END'",
  "CREATE VIEW cr_shares AS SELECT id, cr_share(total) AS share FROM cr_orders",
  "CREATE FUNCTION cr_sum(int, int) RETURNS int LANGUAGE sql STABLE AS 'SELECT $1 + $2'",
  "CREATE OPERATOR ### (LEFTARG = int, RIGHTARG = int, FUNCTION = cr_sum)",
];

test.skipIf(!pg)(
  "PostgreSQL still runs ordinary views, routines and extensions, and says how they fail (V-560)",
  async () => {
    const setup = [...ORDERS, ...POSTGRES_ORDINARY];

    await withDatabase("postgres", pg!, setup, async (read, db) => {
      // One that reads a catalog and stands unused changes nothing.
      await db.unsafe(POSTGRES_READERS[0]!);
      await db.unsafe(POSTGRES_READERS[3]!);

      expect(await read("SELECT id, total FROM cr_paid ORDER BY id")).toEqual([
        [1, 40],
        [2, 0],
      ]);
      expect(await read("SELECT cr_total()::int")).toEqual([[40]]);
      expect(await read("SELECT cr_picks()")).toEqual([[7]]);
      expect(await read("SELECT cr_tables()::int")).toEqual([[3]]);
      expect(await read("SELECT share FROM cr_shares WHERE id = 1")).toEqual([[1]]);
      expect(await read("SELECT 1 ### 2")).toEqual([[3]]);
      expect(await read("SELECT similarity('draft', 'draft')")).toEqual([[1]]);

      for (const sql of [
        "SELECT 1 / total FROM cr_paid",
        "SELECT cr_share(total) FROM cr_orders",
        "SELECT share FROM cr_shares",
        "SELECT 1 / (total ### 0) FROM cr_orders",
      ])
        expect(await read(sql), sql).toMatchObject(BY_ZERO);

      expect(await read("SELECT missing FROM cr_paid")).toMatchObject({
        code: "E-DATA-SQL",
        message: 'column "missing" does not exist at line 1, position 8',
      });
    });
  },
  60_000
);

const DETERMINISTIC = "DETERMINISTIC READS SQL DATA SQL SECURITY INVOKER";

const MYSQL_READERS = [
  "CREATE VIEW cr_view AS SELECT 1 AS n FROM information_schema.COLUMN_STATISTICS",
  "CREATE VIEW cr_nested AS SELECT n FROM cr_view",
  `CREATE FUNCTION cr_direct() RETURNS int ${DETERMINISTIC}
    RETURN (SELECT count(*) FROM information_schema.COLUMN_STATISTICS)`,
  `CREATE FUNCTION cr_outer() RETURNS int ${DETERMINISTIC} RETURN cr_direct()`,
  `CREATE FUNCTION cr_by_view() RETURNS int ${DETERMINISTIC} RETURN (SELECT count(*) FROM cr_nested)`,
  "CREATE PROCEDURE cr_counts(OUT n int) SELECT count(*) INTO n FROM performance_schema.threads",
  `CREATE FUNCTION cr_by_procedure() RETURNS int ${DETERMINISTIC}
    BEGIN DECLARE n int; CALL cr_counts(n); RETURN n; END`,
  "CREATE VIEW cr_calls AS SELECT cr_outer() AS n",
];

const MYSQL_READS = [
  "SELECT count(n) AS n FROM cr_view",
  "SELECT count(n) AS n FROM cr_nested",
  ..."direct outer by_view by_procedure".split(" ").map((name) => `SELECT cr_${name}() AS n`),
  "SELECT n FROM cr_calls",
];

/** More than one row where one is wanted, which MySQL finds only as it runs. */
const failingMysql = (sql: string) =>
  `SELECT IF(n = n, (SELECT 1 UNION SELECT 2), 1) FROM (${sql}) AS r`;

test.skipIf(!mysql)(
  "MySQL refuses a catalog behind a view or routine the same, failing or not (V-560)",
  async () => {
    await withDatabase("mysql", mysql!, [...ORDERS, ...MYSQL_READERS], async (read) => {
      for (const sql of MYSQL_READS) {
        expect(await read(sql), sql).toEqual(REFUSED);
        expect(await read(failingMysql(sql)), failingMysql(sql)).toEqual(REFUSED);
      }
    });
  },
  60_000
);

test.skipIf(!mysql)(
  "MySQL still runs ordinary views and routines, and says how they fail (V-560)",
  async () => {
    const setup = [
      ...ORDERS,
      ...MYSQL_READERS,
      `CREATE FUNCTION cr_total() RETURNS int ${DETERMINISTIC} RETURN (SELECT sum(total) FROM cr_orders)`,
      `CREATE FUNCTION cr_twice(sys int) RETURNS int ${DETERMINISTIC} RETURN sys + cr_total()`,
      "CREATE VIEW cr_totals AS SELECT id, cr_twice(id) AS twice FROM cr_orders",
    ];

    await withDatabase("mysql", mysql!, setup, async (read) => {
      expect(await read("SELECT id, total FROM cr_paid ORDER BY id")).toEqual([
        [1, 40],
        [2, 0],
      ]);
      expect(await read("SELECT cr_twice(2)")).toEqual([[42]]);
      expect(await read("SELECT twice FROM cr_totals WHERE id = 1")).toEqual([[41]]);
      expect(await read(failingMysql("SELECT total AS n FROM cr_paid"))).toMatchObject({
        code: "E-DATA-SQL",
        message: "A subquery returned more than one row (1242)",
      });
    });
  },
  60_000
);
