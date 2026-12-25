/** Opt-in: a read that reaches a catalog is refused the same, whether or not it would fail (V-560). */
import { expect, test } from "bun:test";
import { SQL } from "bun";
import { DataSource, type DataError } from "@polaris/protocol";
import { Redacted } from "effect";
import { executeRead } from "./execution.ts";
import { DataPools } from "./pools.ts";
import type { ResolvedSource } from "./schemaCatalog.ts";
import { disposable } from "./schemaCatalog.real.testing.ts";

const pg = process.env.POLARIS_TEST_PG_URL;

const mysql = process.env.POLARIS_TEST_MYSQL_URL;

type Answer =
  | Awaited<ReturnType<typeof executeRead>>["rows"]
  | Pick<DataError, "code" | "message" | "fix">;

type Read = (sql: string) => Promise<Answer>;

/** Reads as an agent does: the rows, or the error it is given. */
const readerOf =
  (pools: DataPools, { source, connection }: Pick<ResolvedSource, "source" | "connection">): Read =>
  (sql) =>
    executeRead(
      pools,
      { source, connection, sql, limit: 10, redact: true },
      AbortSignal.timeout(30_000)
    ).then(
      ({ rows }) => rows,
      (error: DataError) => ({ code: error.code, message: error.message, fix: error.fix })
    );

const withDatabase = (
  engine: "postgres" | "mysql",
  url: string,
  setup: ReadonlyArray<string>,
  work: (read: Read, db: SQL, resolved: ResolvedSource) => Promise<void>
) =>
  disposable(engine, url, async (db, resolved) => {
    const pools = new DataPools();
    const read = readerOf(pools, resolved);

    try {
      for (const sql of setup) await db.unsafe(sql);
      await work(read, db, resolved);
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
  // MySQL folds this letter to `i`, and JavaScript keeps its dot.
  "CREATE VIEW `cr_İview` AS SELECT 1 AS n FROM information_schema.COLUMN_STATISTICS",
  `CREATE FUNCTION \`cr_İdirect\`() RETURNS int ${DETERMINISTIC}
    RETURN (SELECT count(*) FROM information_schema.COLUMN_STATISTICS)`,
  "CREATE VIEW cr_folded AS SELECT `cr_İdirect`() AS n",
];

const MYSQL_READS = [
  "SELECT count(n) AS n FROM cr_view",
  "SELECT count(n) AS n FROM cr_nested",
  ..."direct outer by_view by_procedure".split(" ").map((name) => `SELECT cr_${name}() AS n`),
  "SELECT n FROM cr_calls",
  "SELECT count(n) AS n FROM `cr_İview`",
  "SELECT n FROM cr_folded",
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

/** The fixture's reads by another user, who has only these grants (on `*.*` or its database). */
const asUser = async (
  db: SQL,
  { source, connection }: ResolvedSource,
  grants: ReadonlyArray<string>,
  work: (read: Read, user: string) => Promise<void>
) => {
  const user = `cr_${crypto.randomUUID().slice(0, 8)}`;
  const password = "cr-pass";
  const pools = new DataPools();

  try {
    await db.unsafe(`CREATE USER ${user} IDENTIFIED BY '${password}'`);

    for (const grant of grants) await db.unsafe(`GRANT ${grant} TO ${user}`);
    const url = new URL(mysql!);
    [url.username, url.password, url.pathname] = [user, password, `/${connection.database}`];

    // MySQL keeps a password it has checked once, so the reader needs no RSA key.
    const first = new SQL({ url: url.toString(), allowPublicKeyRetrieval: true });
    await first`SELECT 1`;
    await first.close();

    await work(
      readerOf(pools, {
        source: new DataSource({
          id: user,
          name: source.name,
          engine: source.engine,
          host: source.host,
          port: source.port,
          database: source.database,
          user,
          locality: source.locality,
          foundIn: source.foundIn,
          access: source.access,
          writes: source.writes,
          label: source.label,
        }),
        connection: { ...connection, username: user, password: Redacted.make(password) },
      }),
      user
    );
  } finally {
    await pools.close();
    await db.unsafe(`DROP USER IF EXISTS ${user}`);
  }
};

const LISTS_FUNCTIONS = [
  "SELECT ON mysql.func",
  "SELECT ON performance_schema.user_defined_functions",
];

const refusedFor = (grant: string): typeof REFUSED => ({
  code: "E-DATA-READ-ONLY",
  message:
    "Polaris can't check whether this statement reads a database catalog: this database user can't see everything a view or function in it reads.",
  fix: `Ask a database admin to grant this user ${grant}, or read the tables directly.`,
});

const MYSQL_UNREAD = [
  ...ORDERS,
  ...MYSQL_READERS,
  `CREATE FUNCTION cr_total() RETURNS int ${DETERMINISTIC} RETURN (SELECT sum(total) FROM cr_orders)`,
  "CREATE VIEW cr_over AS SELECT n FROM cr_view",
  "CREATE VIEW cr_over_routine AS SELECT cr_direct() AS n",
];

/** `db.` stands for the fixture's database. */
test.skipIf(!mysql).each([
  ["a view", ["SELECT ON db.*"], "SELECT count(n) AS n FROM cr_view", "SHOW VIEW on db.cr_view"],
  [
    "a routine that reads a catalog",
    ["SELECT, EXECUTE ON db.*"],
    "SELECT cr_direct() AS n",
    "SHOW_ROUTINE on *.*",
  ],
  [
    "a routine that doesn't",
    ["SELECT, EXECUTE ON db.*"],
    "SELECT cr_total() AS n",
    "SHOW_ROUTINE on *.*",
  ],
  // The outer view's text is open to these two; what is behind it isn't even listed.
  [
    "a view behind a view",
    ["SELECT, SHOW VIEW ON db.cr_over"],
    "SELECT count(n) AS n FROM cr_over",
    "SELECT, SHOW VIEW on db.cr_view",
  ],
  [
    "a routine behind a view",
    ["SELECT, SHOW VIEW ON db.cr_over_routine"],
    "SELECT n FROM cr_over_routine",
    "SHOW_ROUTINE on *.*",
  ],
])(
  "MySQL refuses %s whose text the user can't read, failing or not (V-560)",
  async (_, grants, sql, missing) => {
    await withDatabase("mysql", mysql!, MYSQL_UNREAD, async (_read, db, resolved) => {
      const here = (text: string) => text.replace("db.", `${resolved.connection.database}.`);
      const all = [...grants.map(here), ...LISTS_FUNCTIONS];

      await asUser(db, resolved, all, async (read) => {
        expect(await read(sql)).toEqual(refusedFor(here(missing)));
        expect(await read(failingMysql(sql))).toEqual(refusedFor(here(missing)));
      });
    });
  },
  60_000
);

test.skipIf(!mysql)(
  "MySQL runs what a user with only the usual grants can read (V-560)",
  async () => {
    await withDatabase("mysql", mysql!, MYSQL_UNREAD, async (_, db, resolved) => {
      const { database } = resolved.connection;

      await asUser(db, resolved, [`SELECT ON ${database}.*`, ...LISTS_FUNCTIONS], async (read) => {
        expect(await read("SELECT total FROM cr_orders WHERE id = 1")).toEqual([[40]]);
      });

      const readable = [
        `SELECT, SHOW VIEW, EXECUTE ON ${database}.*`,
        "SHOW_ROUTINE ON *.*",
        ...LISTS_FUNCTIONS,
      ];

      await asUser(db, resolved, readable, async (read) => {
        expect(await read("SELECT total FROM cr_paid WHERE id = 1")).toEqual([[40]]);
        expect(await read("SELECT cr_total()")).toEqual([[40]]);
        expect(await read("SELECT cr_direct()")).toEqual(REFUSED);
      });
    });
  },
  60_000
);

test.skipIf(!mysql)(
  "MySQL follows a routine in a system schema to the tables it names alone (V-560)",
  async () => {
    const own = `cr_${crypto.randomUUID().slice(0, 8)}`;

    const setup = [
      ...ORDERS,
      `CREATE FUNCTION sys.${own}() RETURNS int ${DETERMINISTIC} RETURN (SELECT count(*) FROM sys_config)`,
      `CREATE FUNCTION cr_own() RETURNS int ${DETERMINISTIC} RETURN sys.${own}()`,
      `CREATE FUNCTION cr_setting() RETURNS varchar(128) ${DETERMINISTIC}
        RETURN sys.sys_get_config('statement_truncate_len', '1')`,
      `CREATE FUNCTION cr_size() RETURNS varchar(20) ${DETERMINISTIC} RETURN sys.format_bytes(2048)`,
      `CREATE FUNCTION cr_major() RETURNS int ${DETERMINISTIC} RETURN sys.version_major() > 7`,
      `CREATE FUNCTION cr_cursor() RETURNS int ${DETERMINISTIC}
        BEGIN
          DECLARE n int;
          DECLARE rows_of CURSOR FOR SELECT total FROM cr_orders ORDER BY id;
          OPEN rows_of; FETCH NEXT FROM rows_of INTO n; FETCH FROM rows_of INTO n; CLOSE rows_of;
          RETURN n;
        END`,
    ];

    await withDatabase("mysql", mysql!, setup, async (read, db) => {
      try {
        for (const sql of ["SELECT cr_own() AS n", "SELECT cr_setting() AS n"]) {
          expect(await read(sql), sql).toEqual(REFUSED);
          expect(await read(failingMysql(sql)), sql).toEqual(REFUSED);
        }

        expect(await read("SELECT cr_size(), cr_major(), cr_cursor()")).toEqual([
          ["2.00 KiB", 1, 0],
        ]);
      } finally {
        await db.unsafe(`DROP FUNCTION sys.${own}`);
      }
    });
  },
  60_000
);

test.skipIf(!mysql)(
  "MySQL runs a function whose namesake in another schema the user can't read (V-560)",
  async () => {
    await withDatabase("mysql", mysql!, ORDERS, async (_, db, resolved) => {
      const { database } = resolved.connection;
      const other = `${database}_b`;
      const body = `RETURNS int ${DETERMINISTIC}`;

      try {
        await db.unsafe(`CREATE DATABASE ${other}`);
        await db.unsafe(`CREATE FUNCTION ${other}.cr_same() ${body} RETURN 1`);

        await asUser(
          db,
          resolved,
          [`SELECT, EXECUTE ON ${database}.*`, `EXECUTE ON ${other}.*`, ...LISTS_FUNCTIONS],
          async (read, user) => {
            // One defined by the user itself is open to it.
            await db.unsafe(
              `CREATE DEFINER = ${user} FUNCTION ${database}.cr_same() ${body} RETURN 2`
            );
            expect(await read("SELECT cr_same()")).toEqual([[2]]);
            expect(await read(`SELECT ${other}.cr_same()`)).toEqual(
              refusedFor("SHOW_ROUTINE on *.*")
            );
          }
        );
      } finally {
        await db.unsafe(`DROP DATABASE IF EXISTS ${other}`);
      }
    });
  },
  60_000
);
