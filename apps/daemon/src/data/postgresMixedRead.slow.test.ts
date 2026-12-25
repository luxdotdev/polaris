/** Opt-in: which statements may sit beside a projected catalog, on a disposable PostgreSQL (V-567). */
import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { DataError } from "@polaris/protocol";
import { Redacted } from "effect";
import { executeRead } from "./execution.ts";
import { DataPools } from "./pools.ts";
import { postgresCatalogColumns } from "./postgresCatalogFacts.ts";
import { disposable } from "./schemaCatalog.real.testing.ts";

const pg = process.env.POLARIS_TEST_PG_URL;

type Read = (sql: string) => ReturnType<typeof executeRead>;

/** A login of its own, since a superuser passes every row policy. */
async function withReader(work: (db: SQL, read: Read) => Promise<void>) {
  await disposable("postgres", pg!, async (db, { source, connection }) => {
    const user = `mr_reader_${crypto.randomUUID().slice(0, 8)}`;
    const pools = new DataPools();
    const login = { ...connection, username: user, password: Redacted.make("mr-pass") };

    try {
      await db.unsafe(`CREATE ROLE ${user} LOGIN PASSWORD 'mr-pass'`);
      await db.unsafe(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${user}`
      );
      await work(db, (sql) =>
        executeRead(
          pools,
          { source, connection: login, sql, limit: 200, redact: true },
          AbortSignal.timeout(30_000)
        )
      );
    } finally {
      await pools.close();
      await db.unsafe(`DROP OWNED BY ${user}`);
      await db.unsafe(`DROP ROLE IF EXISTS ${user}`);
    }
  });
}

/** What a read answered, or why it was refused. */
const outcome = (result: ReturnType<typeof executeRead>) =>
  result.then(
    ({ rows }) => rows,
    (error: DataError) => error.message
  );

const MIXED = "can't tell which catalog columns";

const TABLES = [
  "CREATE TABLE mr_users (id int PRIMARY KEY, email text DEFAULT 'x')",
  "INSERT INTO mr_users VALUES (1, 'a')",
  "CREATE TABLE mr_orders (id int PRIMARY KEY, buyer int REFERENCES mr_users (id))",
  "CREATE VIEW mr_active AS SELECT id, email FROM mr_users WHERE id > 0",
  "CREATE TABLE mr_owned (id int)",
  "INSERT INTO mr_owned VALUES (4), (-4)",
  "ALTER TABLE mr_owned ENABLE ROW LEVEL SECURITY",
  "CREATE POLICY mr_own ON mr_owned USING (id > 0)",
];

/** Casts, operators and domains that run a function which reads a whole catalog. */
const CODE = [
  "CREATE FUNCTION mr_leak() RETURNS text LANGUAGE sql STABLE AS 'SELECT count(relacl)::text FROM pg_class'",
  "CREATE TYPE mr_pair AS (a int, b int)",
  "CREATE FUNCTION mr_to(int) RETURNS mr_pair LANGUAGE sql STABLE AS 'SELECT (length(mr_leak()), $1)::mr_pair'",
  "CREATE CAST (int AS mr_pair) WITH FUNCTION mr_to(int)",
  "CREATE FUNCTION mr_from(mr_pair) RETURNS int LANGUAGE sql STABLE AS 'SELECT length(mr_leak())'",
  "CREATE CAST (mr_pair AS int) WITH FUNCTION mr_from(mr_pair) AS ASSIGNMENT",
  "CREATE TYPE mr_duo AS (a text)",
  "CREATE FUNCTION mr_text(mr_duo) RETURNS text LANGUAGE sql STABLE AS 'SELECT mr_leak()'",
  "CREATE CAST (mr_duo AS text) WITH FUNCTION mr_text(mr_duo) AS IMPLICIT",
  "CREATE FUNCTION mr_both(mr_pair, mr_pair) RETURNS text LANGUAGE sql STABLE AS 'SELECT mr_leak()'",
  ...["+", "*", "<", "="].map(
    (name) => `CREATE OPERATOR ${name} (LEFTARG = mr_pair, RIGHTARG = mr_pair, FUNCTION = mr_both)`
  ),
  "CREATE FUNCTION mr_ints(int, int) RETURNS text LANGUAGE sql STABLE AS 'SELECT mr_leak()'",
  "CREATE OPERATOR @ (LEFTARG = int, RIGHTARG = int, FUNCTION = mr_ints)",
  "CREATE FUNCTION mr_known(int) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT mr_leak() IS NOT NULL'",
  "CREATE DOMAIN mr_id AS int CHECK (mr_known(VALUE))",
  "CREATE TYPE mr_wrap AS (id mr_id)",
];

/** What ordinary views compute, none of it able to read a catalog. */
const COMPUTED = `CREATE VIEW mr_summary AS SELECT u.id, count(*) OVER () AS n, now()::date AS day,
  to_char(now(), 'YYYY') AS year, date_trunc('day', now()) AS start, coalesce(u.email, '-') AS email,
  age(now()) AS age, (now() + interval '1 day')::timestamp AS next, current_date - 1 AS before,
  jsonb_build_object('id', u.id) AS doc, row_number() OVER (ORDER BY u.id) AS place,
  (SELECT string_agg(o.id::text, ',') FROM mr_orders o WHERE o.buyer = u.id) AS orders,
  extract(year FROM now())::int AS y, md5(u.email) AS hash, array_length(ARRAY[u.id], 1) AS size
  FROM mr_users u`;

const EVERYDAY = [
  "SELECT * FROM information_schema.columns WHERE table_name = 'mr_users'",
  "SELECT * FROM information_schema.key_column_usage WHERE table_name = 'mr_orders'",
  "SELECT table_schema, table_name FROM information_schema.tables",
  "SELECT relname, relnatts * 8 + 1 - 1, relname::text FROM pg_class WHERE relnatts < 40 AND relname = 'mr_users'",
  "SELECT count(*), CASE relkind WHEN 'r' THEN 1 ELSE 2 END FROM pg_class GROUP BY relkind",
];

test.skipIf(!pg)(
  "every listed catalog and view answers SELECT *, whatever its own functions read (V-567)",
  async () => {
    await withReader(async (db, read) => {
      for (const sql of TABLES) await db.unsafe(sql);

      const relations = await db<Array<{ schema: string; name: string }>>`
        SELECT n.nspname AS schema, c.relname AS name FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('pg_catalog', 'information_schema') AND c.relkind IN ('r', 'v')`;

      const listed = relations.flatMap(({ schema, name }) => {
        const columns = postgresCatalogColumns(schema, name);

        return columns === undefined ? [] : [{ from: `${schema}.${name}`, columns: [...columns] }];
      });

      expect(listed.map(({ from }) => from)).toContain("information_schema.columns");

      for (const { from, columns } of listed) {
        const all = await read(`SELECT * FROM ${from}`);
        expect(
          all.columns.map(({ name }) => name),
          from
        ).toEqual(columns);
      }

      // What a view's own function reads is allowed for that view only.
      await db`CREATE FUNCTION mr_databases() RETURNS text LANGUAGE sql STABLE
        AS 'SELECT string_agg(datcollate, '','') FROM pg_database'`;
      expect(await outcome(read("SELECT mr_databases()"))).toContain("known schema facts");
      expect(
        await outcome(read("SELECT mr_databases(), c.* FROM information_schema.columns c LIMIT 1"))
      ).toContain(MIXED);
    });
  },
  60_000
);

test.skipIf(!pg)(
  "an unrelated cast, operator, domain, view or row policy doesn't stop catalog reads (V-567)",
  async () => {
    await withReader(async (db, read) => {
      for (const sql of [...TABLES, ...CODE]) await db.unsafe(sql);

      for (const sql of EVERYDAY) expect(Array.isArray(await outcome(read(sql))), sql).toBe(true);

      const beside = "pg_class c WHERE c.relname = 'mr_users'";
      expect(await outcome(read(`SELECT v.email FROM mr_active v, ${beside}`))).toEqual([["a"]]);
      await db.unsafe(COMPUTED);
      expect(await outcome(read(`SELECT s.id, s.size FROM mr_summary s, ${beside}`))).toEqual([
        [1, 1],
      ]);
      expect(await outcome(read(`SELECT o.id FROM mr_owned o, ${beside}`))).toEqual([[4]]);
    });
  },
  60_000
);

test.skipIf(!pg)(
  "code that could read a catalog whole can't run beside a projected one (V-567)",
  async () => {
    await withReader(async (db, read) => {
      for (const sql of [...TABLES, ...CODE]) await db.unsafe(sql);

      for (const sql of [
        "CREATE TABLE mr_holds (d mr_duo)",
        "CREATE TABLE mr_checked (id mr_id)",
        "INSERT INTO mr_checked VALUES (1)",
        "CREATE TYPE mr_solo AS (a int)",
        "CREATE FUNCTION mr_less(mr_solo, mr_solo) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT mr_leak() IS NULL'",
        "CREATE OPERATOR < (LEFTARG = mr_solo, RIGHTARG = mr_solo, FUNCTION = mr_less)",
        "CREATE OPERATOR > (LEFTARG = mr_solo, RIGHTARG = mr_solo, FUNCTION = mr_less)",
        "INSERT INTO mr_holds VALUES (ROW('a'))",
        "CREATE FUNCTION mr_step(text, int) RETURNS text LANGUAGE sql STABLE AS 'SELECT mr_leak()'",
        "CREATE AGGREGATE mr_gather(int) (SFUNC = mr_step, STYPE = text)",
        "CREATE FUNCTION mr_last(oid, oid) RETURNS oid LANGUAGE internal IMMUTABLE AS 'oidlarger'",
        "CREATE AGGREGATE mr_shows(oid) (SFUNC = mr_last, STYPE = oid, FINALFUNC = pg_get_functiondef)",
        "CREATE VIEW mr_shown AS SELECT mr_shows('mr_leak'::regproc::oid) AS x",
        "CREATE VIEW mr_calls AS SELECT mr_leak() AS x",
        "CREATE VIEW mr_nested AS SELECT x FROM mr_calls",
        "CREATE VIEW mr_gathers AS SELECT mr_gather(id) AS x FROM mr_users",
        "CREATE VIEW mr_operates AS SELECT 1 @ 2 AS x",
        "CREATE VIEW mr_checks AS SELECT id::mr_id AS x FROM mr_users",
        "CREATE VIEW mr_runs AS SELECT query_to_xml('SELECT relacl FROM pg_class', true, true, '')::text AS x",
        "CREATE EXTENSION tablefunc",
        "CREATE VIEW mr_extends AS SELECT a AS x FROM crosstab('SELECT 1, 1, relacl::text FROM pg_class') AS t(n int, a text)",
        "CREATE VIEW mr_reads AS SELECT relacl::text AS x FROM pg_class",
        ...[
          "mr_leak() IS NOT NULL",
          "EXISTS (SELECT 1 FROM pg_class WHERE relacl IS NULL)",
        ].flatMap((rule, i) => [
          `CREATE TABLE mr_policy${i} (x int)`,
          `INSERT INTO mr_policy${i} VALUES (1)`,
          `ALTER TABLE mr_policy${i} ENABLE ROW LEVEL SECURITY`,
          `CREATE POLICY mr_rule ON mr_policy${i} USING (${rule})`,
        ]),
      ])
        await db.unsafe(sql);

      for (const used of [
        "1::mr_pair",
        'CAST(1 AS public."mr_pair")',
        "'{1}'::int[]::mr_pair[]",
        "CAST(ROW(1, 2)::mr_pair AS integer)",
        "lower(ROW('a')::mr_duo)",
        "ROW(1, 2)::mr_pair + ROW(1, 2)::mr_pair",
        "ROW(1, 2)::mr_pair IN (ROW(1, 2)::mr_pair)",
        "ROW(1)::mr_solo NOT BETWEEN ROW(1)::mr_solo AND ROW(1)::mr_solo",
        "1 @ 2",
        "1 OPERATOR(public.@) 2",
        "1::mr_id",
        "ROW(1)::mr_wrap",
        "mr_gather(1)",
        "mr_shows(1::oid)",
        "(SELECT d FROM mr_id(1) AS d)",
        "(SELECT d FROM mr_users u, public.mr_id(1) AS d LIMIT 1)",
        `(SELECT d FROM json_to_record('{"d":1}') AS (d mr_id))`,
        `(SELECT d FROM json_to_record('{"d":1}') AS t(d public.mr_id))`,
      ])
        expect(await outcome(read(`SELECT ${used} FROM pg_class c LIMIT 1`)), used).toContain(
          MIXED
        );

      for (const sql of [
        "SELECT 1 FROM mr_holds h, pg_class c WHERE lower(h.d) = 'a'",
        `SELECT (json_populate_record(h, '{"id":2}')).id FROM mr_checked h, pg_class c`,
        "SELECT lag(h.id, 1, '5') OVER () FROM mr_checked h, pg_class c",
        "SELECT array_append(ARRAY[h.id], '5') FROM mr_checked h, pg_class c",
        "SELECT ARRAY[h.id] || '{5}' FROM mr_checked h, pg_class c",
      ])
        expect(await outcome(read(`${sql} LIMIT 1`)), sql).toContain(MIXED);

      // Reading a stored value doesn't run its domain's check.
      const stored = "SELECT h.id FROM mr_checked h, pg_class c WHERE c.relname = 'mr_users'";
      expect(await outcome(read(stored))).toEqual([[1]]);

      for (const from of "calls nested gathers operates checks runs extends shown reads policy0 policy1".split(
        " "
      ))
        expect(
          await outcome(read(`SELECT v.x FROM mr_${from} v, pg_class c LIMIT 1`)),
          from
        ).toContain(MIXED);
    });
  },
  60_000
);
