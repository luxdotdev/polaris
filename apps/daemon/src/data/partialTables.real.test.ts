/** Opt-in: what an agent's read hides when its user may see only some of a table's columns (V-527). */
import { expect, test } from "bun:test";
import { SQL } from "bun";
import { type DataError, DataSource, type DataValue } from "@polaris/protocol";
import { Redacted } from "effect";
import { parseConnection } from "./connection.ts";
import { executeRead } from "./execution.ts";
import { DataPools } from "./pools.ts";

const SECRET = "hunter2-S3CRET";

/** Reads as an agent does, through this URL's user. */
const readerAt = (pools: DataPools, url: URL, engine: "postgres" | "mysql") => {
  const { connection } = parseConnection({
    name: "pt",
    url: Redacted.make(url.toString()),
    foundIn: { kind: "manual" },
  })!;

  const source = new DataSource({
    id: `pt-${connection.username}`,
    name: "pt",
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

const mysqlUrl = process.env.POLARIS_TEST_MYSQL_URL;

test.skipIf(!mysqlUrl)(
  "mysql: a function that reads a column this user can't see hides what it returns (V-527)",
  async () => {
    const id = `pt_${crypto.randomUUID().slice(0, 8)}`;
    const admin = new SQL({ url: mysqlUrl!, allowPublicKeyRetrieval: true, max: 1 });
    const pools = new DataPools();
    const fn = "DETERMINISTIC READS SQL DATA SQL SECURITY";
    const [vault, orders, settings] = [`${id}_vault`, `${id}_orders`, `${id}_settings`];

    /** Each view's column `note`, and the table its reason must name; undefined when it shows. */
    const views: ReadonlyArray<readonly [name: string, select: string, needs: string | undefined]> =
      [
        ["definer", `${id}_f()`, vault],
        ["invoker", `${id}_i()`, vault],
        ["nested", `${id}_n()`, vault],
        ["star", `${id}_s()`, vault],
        ["ansi", `${id}_q()`, vault],
        ["invisible", `${id}_h()`, `${id}_unseen`],
        ["by_view", `${id}_b()`, settings],
        ["alias", `(SELECT a.value FROM ${settings} a LIMIT 1)`, settings],
        ["alias_shown", `(SELECT a.status FROM ${orders} a LIMIT 1)`, undefined],
        ["paid", `${id}_paid(1)`, undefined],
        ["counted", `${id}_counted()`, undefined],
      ];

    try {
      for (const statement of [
        `CREATE TABLE ${vault} (id int, value varchar(50))`,
        `INSERT INTO ${vault} VALUES (1, '${SECRET}')`,
        `CREATE TABLE ${settings} (id int, value varchar(50))`,
        `INSERT INTO ${settings} VALUES (1, '${SECRET}')`,
        `CREATE TABLE ${id}_unseen (id int, note varchar(50) INVISIBLE)`,
        `INSERT INTO ${id}_unseen (id, note) VALUES (1, '${SECRET}')`,
        `CREATE TABLE ${orders} (id int, status varchar(20), value int COMMENT 'a, \`b\` (c',
          KEY by_status (status))`,
        `INSERT INTO ${orders} VALUES (1, 'paid', 3)`,
        `CREATE VIEW ${id}_inner AS SELECT value AS x FROM ${settings}`,
        `CREATE FUNCTION ${id}_f() RETURNS varchar(50) ${fn} DEFINER
          RETURN (SELECT value FROM ${vault} LIMIT 1)`,
        `CREATE FUNCTION ${id}_i() RETURNS varchar(50) ${fn} INVOKER
          RETURN (SELECT value FROM ${vault} LIMIT 1)`,
        `CREATE FUNCTION ${id}_n() RETURNS varchar(50) ${fn} DEFINER RETURN ${id}_f()`,
        `CREATE FUNCTION ${id}_s() RETURNS varchar(50) ${fn} DEFINER
          RETURN (SELECT s FROM (SELECT * FROM ${vault}) d(i, s) LIMIT 1)`,
        `CREATE FUNCTION ${id}_h() RETURNS varchar(50) ${fn} DEFINER
          RETURN (SELECT note FROM ${id}_unseen LIMIT 1)`,
        `CREATE FUNCTION ${id}_b() RETURNS varchar(50) ${fn} DEFINER
          RETURN (SELECT x FROM ${id}_inner LIMIT 1)`,
        `CREATE FUNCTION ${id}_paid(wanted int) RETURNS varchar(50) ${fn} DEFINER
          BEGIN
            DECLARE found, n int DEFAULT 0;
            DECLARE label varchar(50);
            WITH c(k, s) AS (SELECT id, status FROM ${orders})
              SELECT c.k, upper(c.s) INTO found, label FROM c WHERE c.k = wanted LIMIT 1;
            SET n = (found + 1);
            RETURN if(n > 1, concat(label, '-', n), 'none');
          END`,
        `CREATE FUNCTION ${id}_counted() RETURNS varchar(50) ${fn} DEFINER
          BEGIN
            DECLARE done, a, total int DEFAULT 0;
            DECLARE b varchar(20);
            DECLARE rows_of CURSOR FOR SELECT o.id, o.status FROM ${orders} AS o;
            DECLARE CONTINUE HANDLER FOR NOT FOUND SET done = 1;
            OPEN rows_of;
            each_row: LOOP
              FETCH rows_of INTO a, b;
              IF done THEN LEAVE each_row; END IF;
              SET total = total + a;
            END LOOP;
            CLOSE rows_of;
            RETURN total;
          END`,
        "SET SESSION sql_mode = 'ANSI_QUOTES'",
        `CREATE FUNCTION ${id}_q() RETURNS varchar(50) ${fn} DEFINER
          RETURN (SELECT "value" FROM "${vault}" LIMIT 1)`,
        "SET SESSION sql_mode = DEFAULT",
        ...views.map(
          ([name, select]) =>
            // The first column's alias is the second's too, over a table that lists the same name.
            `CREATE VIEW ${id}_v_${name} AS
              SELECT (SELECT a.value FROM ${orders} a LIMIT 1) AS n, ${select} AS note`
        ),
        `CREATE USER ${id} IDENTIFIED BY 'pt-pass'`,
        // A privilege on the whole table that shows no more of its columns.
        `GRANT SELECT (id), DELETE ON ${vault} TO ${id}`,
        `GRANT SELECT (id) ON ${settings} TO ${id}`,
        `GRANT SELECT (id) ON ${id}_unseen TO ${id}`,
        `GRANT SELECT ON ${orders} TO ${id}`,
        `GRANT SELECT, SHOW VIEW ON ${id}_inner TO ${id}`,
        ...views.map(([name]) => `GRANT SELECT, SHOW VIEW ON ${id}_v_${name} TO ${id}`),
        `GRANT EXECUTE ON FUNCTION ${id}_f TO ${id}`,
        `GRANT SHOW_ROUTINE ON *.* TO ${id}`,
        `GRANT SELECT ON mysql.func TO ${id}`,
        `GRANT SELECT ON performance_schema.user_defined_functions TO ${id}`,
      ])
        await admin.unsafe(statement);

      const url = new URL(mysqlUrl!);
      [url.username, url.password] = [id, "pt-pass"];

      // MySQL keeps a password it has checked once, so the reader needs no RSA key.
      const first = new SQL({ url: url.toString(), allowPublicKeyRetrieval: true });
      await first`SELECT 1`;
      await first.close();

      const read = readerAt(pools, url, "mysql");
      const shown: Record<string, DataValue | undefined> = {};
      const notes: Record<string, string | undefined> = {};

      for (const [name] of views) {
        const { rows, note } = await read(`SELECT note FROM ${id}_v_${name}`);
        [shown[name], notes[name]] = [rows[0]![0], note];
      }

      const redacted = views.flatMap(([name, , needs]) =>
        needs === undefined ? [] : [[name, "[redacted]"] as const]
      );

      expect(shown).toEqual({
        ...Object.fromEntries(redacted),
        alias_shown: "paid",
        paid: "PAID-2",
        counted: "1",
      });

      for (const [name, , needs] of views)
        if (needs === undefined) expect(notes[name], name).toBeUndefined();
        else expect(notes[name], name).toContain(`SELECT on ${url.pathname.slice(1)}.${needs}`);

      // Its own function's body is open to it, and the function that body calls isn't even listed.
      await admin.unsafe(`REVOKE SHOW_ROUTINE ON *.* FROM ${id}`);
      await admin.unsafe(`CREATE FUNCTION ${id}_g() RETURNS varchar(50) ${fn} DEFINER
        RETURN '${SECRET}'`);
      await admin.unsafe(`CREATE DEFINER = ${id} FUNCTION ${id}_own() RETURNS varchar(50) ${fn} INVOKER
        RETURN ${id}_g()`);
      await admin.unsafe(`CREATE VIEW ${id}_v_own AS SELECT ${id}_own() AS note`);
      await admin.unsafe(`GRANT SELECT, SHOW VIEW ON ${id}_v_own TO ${id}`);

      /** The error an agent reads. */
      const refused = (sql: string) =>
        read(sql).then(
          () => undefined,
          (error: DataError) => ({ code: error.code, fix: error.fix })
        );

      expect((await refused(`SELECT note FROM ${id}_v_own`))?.fix).toContain("SHOW_ROUTINE on *.*");

      // A direct call of a DEFINER function is refused before it runs.
      expect(await refused(`SELECT ${id}_f() AS note`)).toMatchObject({ code: "E-DATA-READ-ONLY" });
      expect(await read(`SELECT id FROM ${vault}`)).toEqual({ note: undefined, rows: [[1]] });
    } finally {
      await pools.close();
      await admin.unsafe(`DROP USER IF EXISTS ${id}`);

      for (const [name] of views) await admin.unsafe(`DROP VIEW IF EXISTS ${id}_v_${name}`);
      await admin.unsafe(`DROP VIEW IF EXISTS ${id}_inner, ${id}_v_own`);

      for (const name of ["f", "i", "n", "s", "q", "h", "b", "paid", "counted", "g", "own"])
        await admin.unsafe(`DROP FUNCTION IF EXISTS ${id}_${name}`);
      await admin.unsafe(`DROP TABLE IF EXISTS ${vault}, ${orders}, ${settings}, ${id}_unseen`);
      await admin.close({ timeout: 0 });
    }
  },
  60_000
);

const pgUrl = process.env.POLARIS_TEST_PG_URL;

test.skipIf(!pgUrl)(
  "postgres: functions and views over a column this user can't select hide it (V-527)",
  async () => {
    const id = `pt_${crypto.randomUUID().slice(0, 8)}`;
    const admin = new SQL({ url: pgUrl!, max: 1 });
    const pools = new DataPools();

    try {
      for (const statement of [
        `CREATE ROLE ${id}_owner`,
        `CREATE ROLE ${id} LOGIN PASSWORD 'pt-pass'`,
        `CREATE SCHEMA ${id} AUTHORIZATION ${id}_owner`,
        `GRANT USAGE ON SCHEMA ${id} TO ${id}`,
        `SET ROLE ${id}_owner`,
        `SET search_path = ${id}`,
        "CREATE TABLE vault (id int, value text)",
        `INSERT INTO vault VALUES (1, '${SECRET}')`,
        "CREATE TABLE orders (id int, status text)",
        "INSERT INTO orders VALUES (1, 'paid')",
        `CREATE FUNCTION f() RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER AS
          'BEGIN RETURN (SELECT value FROM ${id}.vault LIMIT 1); END'`,
        `CREATE FUNCTION g() RETURNS text LANGUAGE sql STABLE AS 'SELECT ${id}.f()'`,
        `CREATE FUNCTION ok() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS
          'SELECT upper(status) FROM ${id}.orders LIMIT 1'`,
        "CREATE VIEW by_f AS SELECT f() AS note",
        "CREATE VIEW by_g AS SELECT g() AS note",
        "CREATE VIEW direct AS SELECT value AS note FROM vault",
        "CREATE VIEW fine AS SELECT ok() AS note",
        `GRANT SELECT (id) ON vault TO ${id}`,
        `GRANT SELECT ON by_f, by_g, direct, fine TO ${id}`,
        "RESET ROLE",
      ])
        await admin.unsafe(statement);

      const url = new URL(pgUrl!);
      [url.username, url.password] = [id, "pt-pass"];
      const read = readerAt(pools, url, "postgres");
      const shown: Record<string, DataValue | undefined> = {};

      for (const view of ["by_f", "by_g", "direct", "fine"])
        shown[view] = (await read(`SELECT note FROM ${id}.${view}`)).rows[0]![0];

      expect(shown).toEqual({
        by_f: "[redacted]",
        by_g: "[redacted]",
        direct: "[redacted]",
        fine: "PAID",
      });
    } finally {
      await pools.close();
      await admin.unsafe("RESET ROLE");
      await admin.unsafe(`DROP SCHEMA IF EXISTS ${id} CASCADE`);
      await admin.unsafe(`DROP ROLE IF EXISTS ${id}`);
      await admin.unsafe(`DROP ROLE IF EXISTS ${id}_owner`);
      await admin.close({ timeout: 0 });
    }
  },
  60_000
);
