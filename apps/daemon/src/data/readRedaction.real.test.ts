/** Opt-in: what an agent's read hides, against disposable PostgreSQL and MySQL databases (V-310). */
import { expect, test } from "bun:test";
import { SQL } from "bun";
import { type DataError, DataSource, type DataValue } from "@polaris/protocol";
import { Redacted } from "effect";
import { parseConnection } from "./connection.ts";
import { executeRead } from "./execution.ts";
import { DataPools, sqlOptions } from "./pools.ts";

const SECRET = "hunter2-S3CRET";

const SETUP = [
  "CREATE TABLE rr_users (id int PRIMARY KEY, email varchar(50), password varchar(50), created_at date)",
  `INSERT INTO rr_users VALUES (1, 'a@example.test', '${SECRET}', '2026-01-02')`,
  "CREATE TABLE rr_api_tokens (id int, value varchar(50))",
  `INSERT INTO rr_api_tokens VALUES (1, '${SECRET}')`,
  "CREATE TABLE rr_orders (id int, total int, status varchar(20), input_tokens int)",
  "INSERT INTO rr_orders VALUES (1, 40, 'paid', 7), (2, 2, 'open', 8)",
  "CREATE VIEW rr_leaky AS SELECT id, password AS p FROM rr_users",
  "CREATE VIEW rr_outer AS SELECT id, p AS q FROM rr_leaky",
  "CREATE VIEW rr_public AS SELECT id, email FROM rr_users",
];

const ENGINE_SETUP = {
  postgres: [
    ...SETUP,
    `CREATE FUNCTION rr_reads() RETURNS text LANGUAGE plpgsql AS
      'BEGIN RETURN (SELECT password FROM public.rr_users LIMIT 1); END'`,
    "CREATE FUNCTION rr_tidy(t text) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT upper(t)'",
    "CREATE VIEW rr_calls AS SELECT id, rr_reads() AS note FROM rr_users",
    "CREATE MATERIALIZED VIEW rr_stored_view AS SELECT id, p AS q FROM rr_leaky",
    "CREATE MATERIALIZED VIEW rr_stored_call AS SELECT id, rr_reads() AS note FROM rr_orders",
    "CREATE MATERIALIZED VIEW rr_stored AS SELECT id, email FROM rr_public",
    "CREATE TABLE rr_parts (id int, password text) PARTITION BY RANGE (id)",
    "CREATE TABLE rr_parts_1 PARTITION OF rr_parts FOR VALUES FROM (0) TO (10)",
    `INSERT INTO rr_parts VALUES (1, '${SECRET}')`,
  ],
  mysql: [
    ...SETUP,
    "CREATE TABLE rr_catalog (id int PRIMARY KEY, email varchar(50), name varchar(30), created_at date, recovery_code varchar(30))",
    "INSERT INTO rr_catalog VALUES (1, 'a@example.test', NULL, '2026-01-02', '2026-02-08')",
    `CREATE FUNCTION rr_reads() RETURNS varchar(50) DETERMINISTIC READS SQL DATA
      SQL SECURITY INVOKER RETURN (SELECT password FROM rr_users LIMIT 1)`,
    `CREATE FUNCTION rr_unmarked() RETURNS varchar(50) DETERMINISTIC NO SQL
      SQL SECURITY INVOKER RETURN (SELECT password FROM rr_users LIMIT 1)`,
    `CREATE FUNCTION rr_nested() RETURNS varchar(50) DETERMINISTIC READS SQL DATA
      SQL SECURITY INVOKER RETURN rr_reads()`,
    "CREATE PROCEDURE rr_copies(OUT v varchar(50)) SELECT p INTO v FROM rr_leaky LIMIT 1",
    `CREATE FUNCTION rr_by_procedure() RETURNS varchar(50) DETERMINISTIC READS SQL DATA
      SQL SECURITY INVOKER BEGIN DECLARE v varchar(50); CALL rr_copies(v); RETURN v; END`,
    `CREATE FUNCTION rr_by_view() RETURNS varchar(50) DETERMINISTIC READS SQL DATA
      SQL SECURITY INVOKER RETURN (SELECT p FROM rr_leaky LIMIT 1)`,
    `CREATE FUNCTION rr_tidy(t varchar(50)) RETURNS varchar(50) DETERMINISTIC NO SQL
      SQL SECURITY INVOKER RETURN upper(t)`,
    `CREATE FUNCTION rr_paid() RETURNS int DETERMINISTIC READS SQL DATA
      SQL SECURITY INVOKER RETURN (SELECT sum(total * 2) FROM rr_orders)`,
    "CREATE VIEW rr_calls AS SELECT id, rr_reads() AS note FROM rr_users",
  ],
};

const DROP = [
  "DROP VIEW IF EXISTS rr_calls",
  "DROP FUNCTION IF EXISTS rr_tidy",
  "DROP VIEW IF EXISTS rr_public",
  "DROP VIEW IF EXISTS rr_outer",
  "DROP VIEW IF EXISTS rr_leaky",
  "DROP FUNCTION IF EXISTS rr_reads",
  "DROP TABLE IF EXISTS rr_users",
  "DROP TABLE IF EXISTS rr_api_tokens",
  "DROP TABLE IF EXISTS rr_orders",
  "DROP TABLE IF EXISTS rr_parts",
];

const ENGINE_DROP = {
  postgres: ["rr_stored", "rr_stored_view", "rr_stored_call"].map(
    (name) => `DROP MATERIALIZED VIEW IF EXISTS ${name}`
  ),
  mysql: [
    "DROP TABLE IF EXISTS rr_catalog",
    "DROP PROCEDURE IF EXISTS rr_copies",
    ...["rr_unmarked", "rr_nested", "rr_by_view", "rr_by_procedure", "rr_paid"].map(
      (name) => `DROP FUNCTION IF EXISTS ${name}`
    ),
  ],
};

const LEAKS = [
  "SELECT email FROM rr_users UNION ALL SELECT password FROM rr_users",
  "SELECT x.email FROM (SELECT email FROM rr_users UNION ALL SELECT password FROM rr_users) x",
  "SELECT 0 AS a, '' AS b, '' AS c, NULL AS d FROM rr_users WHERE 1=0 UNION ALL SELECT * FROM rr_users",
  "SELECT 0 AS a, '' AS b, '' AS c, NULL AS d FROM rr_orders WHERE 1=0 UNION ALL TABLE rr_users",
  "SELECT x.p FROM (SELECT password/**/p FROM rr_users) x",
  "SELECT email FROM (SELECT password/**/email FROM rr_users) x",
  "WITH c AS (SELECT password/**/p FROM rr_users) SELECT c.p FROM c",
  "WITH c(a, b, c, d) AS (SELECT * FROM rr_users) SELECT c FROM c",
  "SELECT /* , email, */ CASE WHEN 1=1 THEN password END email FROM rr_users",
  "SELECT max(password) FROM rr_users",
  "SELECT value FROM rr_api_tokens",
  "SELECT value AS v FROM rr_api_tokens",
  "SELECT p FROM rr_leaky",
  "SELECT * FROM rr_leaky",
  "SELECT concat(p, '') AS email FROM rr_leaky",
  "SELECT q FROM rr_outer",
  "SELECT rr_reads() AS note",
  "SELECT rr_reads() AS rr_users",
  "SELECT rr_reads() AS note FROM rr_users",
  "SELECT note FROM rr_calls",
];

const ENGINE_LEAKS = {
  postgres: [
    ...LEAKS,
    "SELECT id, password/**/id FROM rr_users",
    "SELECT id, CASE WHEN 1=1 THEN password END id FROM rr_users",
    "SELECT u FROM rr_users u",
    "SELECT u.*::text AS x FROM rr_users u",
    "SELECT concat('', public.rr_users.*) AS x FROM rr_users",
    "SELECT '' || u.* AS x FROM rr_users u",
    "SELECT first::text AS x FROM rr_users first",
    "SELECT rows::text AS x FROM (SELECT * FROM rr_users) AS rows",
    "WITH next(a, b, c, d) AS (SELECT * FROM rr_users) SELECT c || '' AS x FROM next",
    "SELECT c || '' AS x FROM rr_users AS filter(a, b, c, d)",
    "SELECT u::text AS x FROM (rr_users u JOIN rr_orders o ON o.id = u.id)",
    "SELECT u::text AS x FROM ((rr_users u CROSS JOIN rr_orders o) CROSS JOIN rr_orders q)",
    "SELECT c || '' AS x FROM (rr_users AS t(a, b, c, d) CROSS JOIN rr_orders o)",
    "SELECT u::text AS x FROM ONLY (rr_users) u",
    "SELECT u::text AS x FROM rr_orders o JOIN rr_orders q ON q.id = o.id, rr_users u",
    "SELECT u::text AS x FROM rr_orders o JOIN rr_orders q USING (id), rr_users AS u",
    "SELECT c || '' AS x FROM rr_orders o JOIN rr_orders q ON true, rr_users t(a, b, c, d)",
    "SELECT 1 AS from, u::text AS x FROM rr_users u",
    "SELECT o.id AS from, u::text FROM rr_orders o, rr_users u",
    `SELECT o.is distinct, u::text AS x FROM (SELECT 1 AS "is") o, rr_users u`,
    `SELECT u::text AS x, o.is distinct FROM (SELECT 1 AS "is") o, rr_users u`,
    "SELECT q FROM rr_stored_view",
    "SELECT note FROM rr_stored_call",
    "SELECT 1 join, u::text AS x FROM rr_users u",
    "SELECT 1 IS DISTINCT FROM 2 AS a, u::text AS x FROM rr_users u",
    "SELECT 1 straight_join, u::text AS x FROM rr_users u",
    "SELECT straight_join::text AS x FROM rr_users straight_join",
    "SELECT c || '' AS x FROM rr_users AS straight_join(a, b, c, d)",
    "SELECT (ARRAY[NULL, u.*, NULL])[2]::text AS x FROM rr_users u",
    "SELECT u.record_out FROM rr_users u",
    "SELECT u.to_json FROM rr_users u",
    "SELECT to_jsonb(u.*) AS j FROM rr_users u",
    "SELECT x FROM (SELECT * FROM rr_users) x",
    "SELECT id, password||$$$$id FROM rr_users",
    "SELECT t.c FROM rr_users AS t(a, b, c, d)",
    "SELECT * FROM (VALUES (0,'','',NULL::date)) v WHERE false UNION ALL TABLE rr_users",
  ],
  mysql: [
    ...LEAKS,
    "SELECT p `😀` FROM rr_leaky",
    "SELECT concat(c, '') AS x FROM (SELECT * FROM rr_users) AS offset(a, b, c, d)",
    "SELECT concat(c, '') AS x FROM (SELECT * FROM rr_users) AS returning(a, b, c, d)",
    "SELECT concat(c, '') AS x FROM (SELECT * FROM rr_users) offset(a, b, c, d)",
    "SELECT rr_unmarked() AS note",
    "SELECT rr_nested() AS note",
    "SELECT rr_by_procedure() AS note",
    "SELECT rr_by_view() AS note",
    "SELECT concat(c, '') AS x FROM (SELECT * FROM rr_users) AS any(a, b, c, d)",
    "SELECT concat(c, '') AS x FROM (SELECT * FROM rr_users) AS only(a, b, c, d)",
    "SELECT concat(c, '') AS x FROM rr_orders o JOIN rr_orders q ON true, (SELECT * FROM rr_users) t(a, b, c, d)",
    "SELECT p FROM (SELECT password#\n p FROM rr_users) x",
    "SELECT id, password 'email' FROM rr_users",
    "SELECT id, password 'e\\mail' FROM rr_users",
  ],
};

/** Each read and the rows it must still show; [redacted] marks the only cells to hide. */
const VISIBLE: ReadonlyArray<readonly [string, DataValue[][]]> = [
  ["SELECT id, email FROM rr_users", [[1, "a@example.test"]]],
  ["SELECT email AS e FROM rr_users", [["a@example.test"]]],
  ["SELECT id, email FROM rr_users WHERE password IS NOT NULL", [[1, "a@example.test"]]],
  ["SELECT * FROM rr_users", [[1, "a@example.test", "[redacted]", "2026-01-02"]]],
  ["SELECT u.* FROM rr_users u", [[1, "a@example.test", "[redacted]", "2026-01-02"]]],
  [
    "SELECT u.email, o.total FROM rr_users u JOIN rr_orders o ON o.id = u.id",
    [["a@example.test", 40]],
  ],
  ["SELECT upper(email) AS e FROM rr_users", [["A@EXAMPLE.TEST"]]],
  ["SELECT id, email FROM rr_public", [[1, "a@example.test"]]],
  [
    "SELECT * FROM rr_public UNION ALL SELECT * FROM rr_public",
    [
      [1, "a@example.test"],
      [1, "a@example.test"],
    ],
  ],
  ["SELECT id FROM rr_api_tokens", [[1]]],
  ["SELECT total FROM rr_orders UNION ALL SELECT id FROM rr_orders WHERE id = 1", [[40], [2], [1]]],
  [
    "SELECT * FROM rr_orders UNION ALL SELECT * FROM rr_orders WHERE id = 9",
    [
      [1, 40, "paid", 7],
      [2, 2, "open", 8],
    ],
  ],
  ["SELECT CASE WHEN total > 9 THEN 'big' END size FROM rr_orders WHERE id = 1", [["big"]]],
  ["SELECT rr_tidy(status) AS s FROM rr_orders WHERE id = 1", [["PAID"]]],
  ["SELECT total/**/t FROM rr_orders WHERE id = 1", [[40]]],
  ["WITH c(a, b) AS (SELECT id, status FROM rr_orders WHERE id = 1) SELECT b FROM c", [["paid"]]],
  ["SELECT status FROM rr_orders JOIN (SELECT 1 AS id) b USING (id)", [["paid"]]],
  ["SELECT status FROM rr_orders NATURAL JOIN (SELECT 1 AS id) b", [["paid"]]],
  [
    "SELECT status, max(total) AS highest FROM rr_orders GROUP BY status ORDER BY status",
    [
      ["open", 2],
      ["paid", 40],
    ],
  ],
  [
    "SELECT status, max(status) OVER () AS highest FROM rr_orders ORDER BY id",
    [
      ["paid", "paid"],
      ["open", "paid"],
    ],
  ],
  [
    "WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 2) SELECT concat('', n) FROM c ORDER BY n",
    [["1"], ["2"]],
  ],
];

const PG_VISIBLE: typeof VISIBLE = [
  [
    "SELECT lower(u.email) AS e, 1 AS from FROM rr_orders o JOIN rr_users u ON u.id = o.id AND o.total <> ALL (ARRAY[1, 2]), rr_public v",
    [["a@example.test", 1]],
  ],
  [
    "SELECT email, u.* FROM rr_users u WHERE password <> ''",
    [["a@example.test", 1, "a@example.test", "[redacted]", "2026-01-02"]],
  ],
  ["SELECT id, email FROM rr_stored", [[1, "a@example.test"]]],
  ["SELECT id FROM rr_parts", [[1]]],
  ["SELECT count(*)::int AS n FROM rr_parts", [[1]]],
  ["SELECT count(*)::int AS n FROM rr_users", [[1]]],
  ["SELECT o FROM rr_orders o WHERE id = 1", [["(1,40,paid,7)"]]],
];

const MYSQL_VISIBLE: typeof VISIBLE = [
  [
    "SELECT email FROM rr_users WHERE password IS NULL UNION ALL SELECT email FROM rr_users",
    [["[redacted]"]],
  ],
  ["SELECT id, email FROM rr_users JOIN rr_orders USING (id)", [[1, "a@example.test"]]],
  ["SELECT id, email FROM rr_users NATURAL JOIN rr_orders", [[1, "a@example.test"]]],
  [
    "SELECT email, CAST(EXISTS (SELECT * FROM rr_users) AS CHAR) AS present FROM rr_users",
    [["a@example.test", "1"]],
  ],
  [
    "SELECT email, CAST((SELECT n.* FROM (SELECT 1 AS id) n) AS CHAR) AS local_id FROM rr_users",
    [["a@example.test", "1"]],
  ],
  ["SELECT email AS `Émail` FROM rr_users", [["[redacted]"]]],
  ["SELECT concat(rr_paid(), '') AS n", [["84"]]],
  ["SELECT id, email FROM rr_users USE INDEX (PRIMARY)", [[1, "a@example.test"]]],
  ["SELECT u.email FROM (SELECT email FROM rr_users) AS u", [["a@example.test"]]],
  [
    "WITH c AS (SELECT id, email FROM rr_users) SELECT id, email AS ` mail` FROM c",
    [[1, "a@example.test"]],
  ],
  ["SELECT `O`.`STATUS` AS `État` FROM rr_orders `O` WHERE id = 1", [["paid"]]],
  ["SELECT 'literal' AS label, IF(NOW() IS NULL, 'no', 'yes') AS clock", [["literal", "yes"]]],
];

const MYSQL_COMPAT: ReadonlyArray<{
  sql: string;
  hidden: boolean[];
  row: DataValue[];
}> = [
  {
    sql: "SELECT id, c.email, o.total FROM rr_catalog c JOIN rr_orders o USING (id)",
    hidden: [false, false, false],
    row: [1, "a@example.test", 40],
  },
  {
    sql: "SELECT id, c.email, o.total FROM rr_catalog c NATURAL JOIN rr_orders o",
    hidden: [false, false, false],
    row: [1, "a@example.test", 40],
  },
  {
    sql: `SELECT CAST(c.id + 1 AS CHAR) AS next_id, CAST(o.total * 2 AS CHAR) AS doubled,
        'x' AS label, coalesce(name, '') AS item_name, CAST(length(email) AS CHAR) AS size,
        coalesce(recovery_code, '') AS internal_name, CAST(length(recovery_code) AS CHAR) AS internal_size
      FROM rr_catalog c JOIN rr_orders o ON c.id = o.id`,
    hidden: [false, false, false, false, false, true, true],
    row: ["2", "80", "x", "", "14", "[redacted]", "[redacted]"],
  },
  {
    sql: `SELECT CAST(count(*) > 0 AS CHAR) AS has_rows, CAST(count(DISTINCT email) AS CHAR) AS addresses,
        min(email) AS first_address, max(email) AS last_address,
        CAST(count(DISTINCT recovery_code) AS CHAR) AS internal_count, max(recovery_code) AS internal_max
      FROM rr_catalog`,
    hidden: [false, false, false, false, true, true],
    row: ["1", "1", "a@example.test", "a@example.test", "[redacted]", "[redacted]"],
  },
  {
    sql: `SELECT date(created_at) AS published_day, date_format(created_at, '%Y-%m') AS published_month,
        CASE WHEN NOW() IS NOT NULL THEN 'yes' ELSE 'no' END AS clock,
        date(recovery_code) AS internal_day, date_format(recovery_code, '%Y-%m') AS internal_month
      FROM rr_catalog`,
    hidden: [false, false, false, true, true],
    row: ["2026-01-02", "2026-01", "yes", "[redacted]", "[redacted]"],
  },
  {
    sql: `SELECT CASE WHEN id > 0 THEN 'yes' ELSE 'no' END AS enabled,
        CASE WHEN id IN (1, 2) THEN upper(email) END AS display,
        CASE WHEN recovery_code IS NOT NULL THEN 'yes' ELSE 'no' END AS internal_enabled,
        CAST(recovery_code AS CHAR) AS internal_display
      FROM rr_catalog`,
    hidden: [false, false, true, true],
    row: ["yes", "A@EXAMPLE.TEST", "[redacted]", "[redacted]"],
  },
  {
    sql: `SELECT CAST(row_number() OVER (ORDER BY id) AS CHAR) AS ordinal,
        CAST(max(id) OVER () AS CHAR) AS last_id,
        CAST(row_number() OVER (ORDER BY recovery_code) AS CHAR) AS internal_ordinal
      FROM rr_catalog`,
    hidden: [false, false, true],
    row: ["1", "1", "[redacted]"],
  },
  {
    sql: `SELECT CAST((SELECT count(*) FROM rr_orders o WHERE o.id = c.id) AS CHAR) AS matches,
        CAST(EXISTS (SELECT 1 FROM rr_orders o WHERE o.id = c.id) AS CHAR) AS has_order,
        CAST((SELECT count(*) FROM rr_orders o JOIN rr_catalog j ON j.id = o.id
          AND j.email IS NOT NULL WHERE o.id = c.id) AS CHAR) AS listed_matches
      FROM rr_catalog c`,
    hidden: [false, false, false],
    row: ["1", "1", "1"],
  },
  {
    sql: `SELECT c.email, CAST((SELECT count(*) FROM rr_orders o JOIN rr_catalog j ON j.id = o.id
          AND j.recovery_code IS NOT NULL WHERE o.id = c.id) AS CHAR) AS internal_matches
      FROM rr_catalog c`,
    hidden: [true, true],
    row: ["[redacted]", "[redacted]"],
  },
];

for (const engine of ["postgres", "mysql"] as const) {
  const url = process.env[engine === "postgres" ? "POLARIS_TEST_PG_URL" : "POLARIS_TEST_MYSQL_URL"];

  test.skipIf(!url)(
    `${engine}: an agent's read hides credentials under any name and shows the rest (V-310)`,
    async () => {
      const { connection } = parseConnection({
        name: "rr",
        url: Redacted.make(url!),
        foundIn: { kind: "manual" },
      })!;

      const source = new DataSource({
        id: `rr-${engine}`,
        name: "rr",
        engine,
        host: connection.hostname,
        port: connection.port,
        database: connection.database,
        user: connection.username,
        locality: "local",
        foundIn: { kind: "manual" },
        access: "read",
        writes: "ask",
        label: { text: "", colour: "none" },
      });

      const pools = new DataPools();

      const admin = new SQL({
        ...sqlOptions(source, connection),
        allowPublicKeyRetrieval: engine === "mysql",
      });

      /** The rows with their hidden columns masked, as the queries service masks them. */
      const read = async (sql: string, expectedHidden?: ReadonlyArray<boolean>) => {
        const { rows, columns, hidden } = await executeRead(
          pools,
          { source, connection, sql, limit: 200, redact: true },
          new AbortController().signal
        );

        expect(hidden?.length, sql).toBe(columns.length);

        if (expectedHidden !== undefined) expect(hidden, sql).toEqual(expectedHidden);

        return rows.map((row) =>
          row.map((cell, i) =>
            hidden![i] || columns[i]!.name === "password" ? "[redacted]" : cell
          )
        );
      };

      try {
        for (const statement of [...ENGINE_DROP[engine], ...DROP, ...ENGINE_SETUP[engine]])
          await admin.unsafe(statement);
        const leaked: string[] = [];

        for (const sql of ENGINE_LEAKS[engine]) {
          const rows = await read(sql);
          expect(rows.length, sql).toBeGreaterThan(0);

          if (JSON.stringify(rows).includes(SECRET)) leaked.push(sql);
        }

        expect(leaked).toEqual([]);

        for (const [sql, rows] of [
          ...VISIBLE,
          ...(engine === "postgres" ? PG_VISIBLE : MYSQL_VISIBLE),
        ])
          expect(await read(sql), sql).toEqual(rows);

        if (engine === "mysql") {
          for (const { sql, hidden, row } of MYSQL_COMPAT)
            expect(await read(sql, hidden), sql).toEqual([row]);

          const [setting] = await admin<Array<{ casing: string }>>`SELECT
            IF(@@global.lower_case_table_names = 0, 'exact', 'folded') AS casing`;

          const email =
            "WITH RR_USERS AS (SELECT status AS label FROM rr_orders) SELECT email FROM rr_users";

          const status =
            "WITH RR_USERS AS (SELECT status AS email FROM rr_orders WHERE id = 1) SELECT email FROM rr_users";

          if (setting?.casing === "exact")
            expect(await read(email, [false])).toEqual([["a@example.test"]]);
          else expect(await read(status, [false])).toEqual([["paid"]]);
        }
      } finally {
        for (const statement of [...ENGINE_DROP[engine], ...DROP]) await admin.unsafe(statement);
        await pools.close();
        await admin.close({ timeout: 0 });
      }
    },
    60_000
  );
}

const pgUrl = process.env.POLARIS_TEST_PG_URL;

test.skipIf(!pgUrl)(
  "postgres: a read whose tables can't be listed still answers, and hides more",
  async () => {
    const user = `rr_reader_${crypto.randomUUID().slice(0, 8)}`;
    const admin = new SQL(pgUrl!);
    const target = new URL(pgUrl!);
    [target.username, target.password] = [user, "rr-pass"];

    const { connection } = parseConnection({
      name: "rr",
      url: Redacted.make(target.toString()),
      foundIn: { kind: "manual" },
    })!;

    const source = new DataSource({
      id: "rr-reader",
      name: "rr",
      engine: "postgres",
      host: connection.hostname,
      port: connection.port,
      database: connection.database,
      user,
      locality: "local",
      foundIn: { kind: "manual" },
      access: "read",
      writes: "ask",
      label: { text: "", colour: "none" },
    });

    const pools = new DataPools();

    const hidden = async (sql: string) =>
      (
        await executeRead(
          pools,
          { source, connection, sql, limit: 5, redact: true },
          new AbortController().signal
        )
      ).hidden;

    try {
      await admin.unsafe(`CREATE ROLE ${user} LOGIN PASSWORD 'rr-pass'`);
      await admin.unsafe(`CREATE TABLE ${user}_t (id int, note text)`);
      await admin.unsafe(`GRANT SELECT ON ${user}_t TO ${user}`);
      await admin.unsafe(`CREATE TABLE ${user}_s (id int, password text)`);
      await admin.unsafe(`CREATE VIEW ${user}_v AS SELECT id, password AS p FROM ${user}_s`);
      await admin.unsafe(`GRANT SELECT ON ${user}_v TO ${user}`);
      // A view's definition is open to every PostgreSQL user, so this one is traced.
      expect(await hidden(`SELECT id, p FROM ${user}_v`)).toEqual([false, true]);
      const union = `SELECT * FROM ${user}_t UNION ALL SELECT * FROM ${user}_t`;
      expect(await hidden(union)).toEqual([false, false]);

      await admin.unsafe("REVOKE SELECT ON pg_catalog.pg_locks FROM PUBLIC");
      expect(await hidden(`SELECT id, note FROM ${user}_t`)).toEqual([false, false]);
      expect(await hidden(union)).toEqual([true, true]);
      expect(await hidden(`SELECT note AS n FROM ${user}_t`)).toEqual([true]);

      // Nothing says what a view reads then, so it is refused, not only hidden (V-521, ENG-1643).
      const refusal = (sql: string) =>
        hidden(sql).then(
          () => "answered",
          (error: Error) => error.message
        );

      expect(await refusal(`SELECT id, p FROM ${user}_v`)).toContain("can't read pg_locks");
      expect(await refusal(`SELECT x.p FROM (SELECT p FROM ${user}_v) x`)).toContain(
        "can't read pg_locks"
      );
    } finally {
      await admin.unsafe("GRANT SELECT ON pg_catalog.pg_locks TO PUBLIC");
      await pools.close();
      await admin.unsafe(`DROP VIEW IF EXISTS ${user}_v`);
      await admin.unsafe(`DROP TABLE IF EXISTS ${user}_s`);
      await admin.unsafe(`DROP TABLE IF EXISTS ${user}_t`);
      await admin.unsafe(`DROP ROLE IF EXISTS ${user}`);
      await admin.close({ timeout: 0 });
    }
  },
  60_000
);

test.skipIf(!process.env.POLARIS_TEST_MYSQL_URL)(
  "mysql: a view's call to a function this user can't see is refused (V-310, V-560)",
  async () => {
    const url = process.env.POLARIS_TEST_MYSQL_URL!;
    const user = `rr_${crypto.randomUUID().slice(0, 8)}`;
    const target = new URL(url);
    const admin = new SQL({ url, allowPublicKeyRetrieval: true });
    [target.username, target.password] = [user, "rr-pass"];

    const { connection } = parseConnection({
      name: "rr",
      url: Redacted.make(target.toString()),
      foundIn: { kind: "manual" },
    })!;

    const source = new DataSource({
      id: "rr-viewer",
      name: "rr",
      engine: "mysql",
      host: connection.hostname,
      port: connection.port,
      database: connection.database,
      user,
      locality: "local",
      foundIn: { kind: "manual" },
      access: "read",
      writes: "ask",
      label: { text: "", colour: "none" },
    });

    const pools = new DataPools();

    try {
      await admin.unsafe(`CREATE FUNCTION ${user}_f() RETURNS varchar(50) DETERMINISTIC NO SQL
        RETURN '${SECRET}'`);
      await admin.unsafe(`CREATE VIEW ${user}_v AS SELECT 1 AS id, ${user}_f() AS note`);
      await admin.unsafe(`CREATE USER ${user} IDENTIFIED BY 'rr-pass'`);
      await admin.unsafe(`GRANT SELECT, SHOW VIEW ON ${user}_v TO ${user}`);
      await admin.unsafe(`GRANT SELECT ON mysql.func TO ${user}`);
      await admin.unsafe(`GRANT SELECT ON performance_schema.user_defined_functions TO ${user}`);

      // MySQL keeps a password it has checked once, so the reader needs no RSA key.
      const first = new SQL({ url: target.toString(), allowPublicKeyRetrieval: true });
      await first`SELECT 1`;
      await first.close();

      // Its own function reads the view, which the outer statement can shadow with a CTE's name.
      await admin.unsafe(`CREATE DEFINER = ${user} FUNCTION ${user}_g() RETURNS varchar(50)
        DETERMINISTIC NO SQL SQL SECURITY INVOKER RETURN (SELECT note FROM ${user}_v)`);
      await admin.unsafe(`GRANT EXECUTE ON FUNCTION ${user}_g TO ${user}`);

      const check = async (sql: string) => {
        const fix = await executeRead(
          pools,
          { source, connection, sql, limit: 5, redact: true },
          new AbortController().signal
        ).then(
          () => "ran",
          (error: DataError) => error.fix
        );

        expect(fix, sql).toContain("SHOW_ROUTINE on *.*");
      };

      await check(`SELECT note FROM ${user}_v`);
      await check(`SELECT ${user}_g() AS note`);
      await check(`WITH ${user}_f(x) AS (SELECT 1) SELECT ${user}_g() AS note FROM ${user}_f`);

      // The same name in another schema, which this user may see, is another function.
      await admin.unsafe(`CREATE DATABASE ${user}_d`);
      await admin.unsafe(`CREATE DEFINER = ${user} FUNCTION ${user}_d.${user}_f() RETURNS int
        DETERMINISTIC NO SQL RETURN 1`);
      await check(`SELECT note FROM ${user}_v`);
    } finally {
      await pools.close();
      await admin.unsafe(`DROP USER IF EXISTS ${user}`);
      await admin.unsafe(`DROP VIEW IF EXISTS ${user}_v`);
      await admin.unsafe(`DROP FUNCTION IF EXISTS ${user}_f`);
      await admin.unsafe(`DROP FUNCTION IF EXISTS ${user}_g`);
      await admin.unsafe(`DROP DATABASE IF EXISTS ${user}_d`);
      await admin.close({ timeout: 0 });
    }
  },
  60_000
);

test.skipIf(!process.env.POLARIS_TEST_MYSQL_URL)(
  "mysql: a view this user can't read is refused, and one it can't trace hides its columns (V-521, V-560)",
  async () => {
    const url = process.env.POLARIS_TEST_MYSQL_URL!;
    const id = `rr_${crypto.randomUUID().slice(0, 8)}`;
    const admin = new SQL({ url, allowPublicKeyRetrieval: true });
    const pools = new DataPools();

    /** Reads as a new user with these grants on the fixture's objects. */
    const reader = async (user: string, grants: ReadonlyArray<string>) => {
      const target = new URL(url);
      [target.username, target.password] = [`${id}_${user}`, "rr-pass"];
      await admin.unsafe(`CREATE USER ${id}_${user} IDENTIFIED BY 'rr-pass'`);

      for (const grant of grants) await admin.unsafe(`GRANT ${grant} TO ${id}_${user}`);

      // MySQL keeps a password it has checked once, so the reader needs no RSA key.
      const first = new SQL({ url: target.toString(), allowPublicKeyRetrieval: true });
      await first`SELECT 1`;
      await first.close();

      const { connection } = parseConnection({
        name: "rr",
        url: Redacted.make(target.toString()),
        foundIn: { kind: "manual" },
      })!;

      const source = new DataSource({
        id: `rr-${user}`,
        name: "rr",
        engine: "mysql",
        host: connection.hostname,
        port: connection.port,
        database: connection.database,
        user: connection.username,
        locality: "local",
        foundIn: { kind: "manual" },
        access: "read",
        writes: "ask",
        label: { text: "", colour: "none" },
      });

      return async (sql: string) => {
        const { rows, hidden, hiddenNote } = await executeRead(
          pools,
          { source, connection, sql, limit: 5, redact: true },
          new AbortController().signal
        );

        return {
          note: hiddenNote,
          rows: rows.map((row) => row.map((cell, i) => (hidden![i] ? "[redacted]" : cell))),
        };
      };
    };

    const leaks = async (
      read: Awaited<ReturnType<typeof reader>>,
      statements: ReadonlyArray<string>
    ) => {
      const shown: string[] = [];

      for (const sql of statements) {
        const { rows, note } = await read(sql);
        expect(rows.length, sql).toBeGreaterThan(0);
        expect(note, sql).toContain("SHOW VIEW on ");

        if (JSON.stringify(rows).includes(SECRET)) shown.push(sql.replaceAll(id, "t"));
      }

      return shown;
    };

    const refused = async (
      read: Awaited<ReturnType<typeof reader>>,
      statements: ReadonlyArray<string>
    ) => {
      for (const sql of statements) {
        const fix = await read(sql).then(
          () => "ran",
          (error: DataError) => error.fix
        );

        expect(fix, sql).toContain("SHOW VIEW on ");
      }
    };

    const [users, orders] = [`${id}_users`, `${id}_orders`];

    try {
      for (const statement of [
        `CREATE TABLE ${users} (id int, email varchar(50), password varchar(50))`,
        `INSERT INTO ${users} VALUES (1, 'a@example.test', '${SECRET}')`,
        `CREATE TABLE ${orders} (id int, status varchar(20))`,
        `INSERT INTO ${orders} VALUES (1, 'paid')`,
        `CREATE VIEW ${id}_v AS SELECT id, password AS p FROM ${users}`,
        `CREATE VIEW ${id}_o AS SELECT id, p AS q FROM ${id}_v`,
        `CREATE VIEW ${id}_w AS SELECT p AS w FROM ${id}_v`,
        `CREATE VIEW ${id}_oo AS SELECT q AS r FROM ${id}_o`,
        `CREATE VIEW ${id}_c AS WITH k AS (SELECT p AS s FROM ${id}_v) SELECT s AS w FROM k`,
        `CREATE VIEW ${id}_j AS SELECT o.status, x.p AS j FROM ${orders} o
          JOIN (SELECT id, p FROM ${id}_v) x ON x.id = o.id`,
        `CREATE VIEW ${id}_ok AS SELECT u.email AS mail, trim(both ' ' from o.status) AS st
          FROM ${users} u JOIN ${orders} o ON (o.id = u.id AND concat(u.email, o.status) <> '')`,
        `CREATE FUNCTION ${id}_f() RETURNS varchar(50) DETERMINISTIC READS SQL DATA
          SQL SECURITY INVOKER RETURN (SELECT p FROM ${id}_v LIMIT 1)`,
      ])
        await admin.unsafe(statement);

      // SELECT everywhere and SHOW VIEW nowhere: a common read-only user.
      const everywhere = await reader("all", ["SELECT ON *.*", "EXECUTE ON *.*"]);

      await refused(everywhere, [
        `SELECT p FROM ${id}_v`,
        `SELECT * FROM ${id}_v`,
        `SELECT v.* FROM ${id}_v v JOIN ${orders} o ON o.id = v.id`,
        `SELECT concat(p, '') AS email FROM ${id}_v`,
        `SELECT max(p) FROM ${id}_v`,
        `SELECT status FROM ${orders} UNION ALL SELECT p FROM ${id}_v`,
        `WITH c AS (SELECT p FROM ${id}_v) SELECT p FROM c`,
        `WITH c(a, b) AS (SELECT * FROM ${id}_v) SELECT b FROM c`,
        `SELECT x.p FROM (SELECT p FROM ${id}_v) x`,
        `SELECT (SELECT p FROM ${id}_v LIMIT 1) AS note FROM ${orders}`,
        `SELECT (SELECT q FROM ${id}_o LIMIT 1) status FROM ${orders}`,
        `SELECT r FROM ${id}_oo`,
        `SELECT w FROM ${id}_c`,
        `SELECT j FROM ${id}_j`,
        `SELECT ${id}_f() AS note`,
        `SELECT count(*) AS n FROM ${id}_v`,
        `SELECT o.status FROM ${orders} o JOIN ${id}_v v ON v.id = o.id`,
      ]);

      expect(await everywhere(`SELECT * FROM ${users}`)).toEqual({
        note: undefined,
        rows: [[1, "a@example.test", "[redacted]"]],
      });

      const visible: ReadonlyArray<readonly [string, DataValue[][]]> = [
        [`SELECT id, email FROM ${users}`, [[1, "a@example.test"]]],
        [`SELECT status s FROM ${orders}`, [["paid"]]],
      ];

      for (const [sql, rows] of visible)
        expect(await everywhere(sql), sql).toEqual({ note: undefined, rows });

      // The outer view's definition is readable, and what it reads isn't listed at all.
      const nested = await reader("nested", [
        `SELECT, SHOW VIEW ON ${id}_o`,
        `SELECT, SHOW VIEW ON ${id}_c`,
        `SELECT, SHOW VIEW ON ${id}_j`,
        `SELECT ON ${orders}`,
        "SELECT ON mysql.func",
        "SELECT ON performance_schema.user_defined_functions",
      ]);

      await refused(nested, [
        `SELECT q FROM ${id}_o`,
        `SELECT w FROM ${id}_c`,
        `SELECT j FROM ${id}_j`,
        `SELECT concat(q, '') AS status FROM ${id}_o`,
      ]);

      // The view behind is readable, and lists only the column this user may select.
      const column = await reader("column", [
        `SELECT, SHOW VIEW ON ${id}_w`,
        `SELECT (id), SHOW VIEW ON ${id}_v`,
        `SELECT ON ${users}`,
      ]);

      expect(await leaks(column, [`SELECT w FROM ${id}_w`])).toEqual([]);

      // With SHOW VIEW, a view is traced again: one that reads no credential shows its columns.
      const granted = await reader("granted", ["SELECT, SHOW VIEW ON *.*"]);

      expect(await granted(`SELECT p FROM ${id}_v`)).toEqual({
        note: undefined,
        rows: [["[redacted]"]],
      });
      expect(await granted(`SELECT mail, st FROM ${id}_ok`)).toEqual({
        note: undefined,
        rows: [["a@example.test", "paid"]],
      });
    } finally {
      await pools.close();

      for (const user of ["all", "nested", "column", "granted"])
        await admin.unsafe(`DROP USER IF EXISTS ${id}_${user}`);
      await admin.unsafe(`DROP FUNCTION IF EXISTS ${id}_f`);

      for (const view of ["ok", "w", "j", "c", "oo", "o", "v"])
        await admin.unsafe(`DROP VIEW IF EXISTS ${id}_${view}`);
      await admin.unsafe(`DROP TABLE IF EXISTS ${users}, ${orders}`);
      await admin.close({ timeout: 0 });
    }
  },
  60_000
);
