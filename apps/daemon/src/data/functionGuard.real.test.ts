/** Opt-in: the read path's function guard against disposable superuser databases. */
import { expect, test } from "bun:test";
import { SQL } from "bun";
import { DataError, DataSource } from "@polaris/protocol";
import { Redacted } from "effect";
import { parseConnection } from "./connection.ts";
import { executeRead } from "./execution.ts";
import { DataPools, sqlOptions } from "./pools.ts";

const DENIED = {
  postgres: [
    "SELECT ('/etc/hostname'::text).pg_read_file",
    "SELECT ('/etc/hostname').pg_read_file",
    "SELECT (0.1::float8).pg_sleep",
    "SELECT (42::bigint).pg_advisory_lock",
    "SELECT (x.a).pg_ls_dir FROM (SELECT '.'::text AS a) x",
    "SELECT ('/etc/hostname').pg_read_file.length",
    "SELECT ( '.' ) . /* gap */ \"pg_ls_dir\"",
    "SELECT ('select set_config(''application_name'',''pwned'',false)::tsvector').ts_stat",
    "SELECT (pg_backend_pid()).pg_terminate_backend",
    "SELECT ('x').pg_create_restore_point",
    "SELECT pg_create_physical_replication_slot('s2f5_slot', true)",
    "SELECT pg_drop_replication_slot('s2f5_slot')",
    "SELECT pg_replication_origin_create('s2f5_origin')",
    "SELECT pg_switch_wal()",
    "SELECT pg_create_restore_point('s2f5')",
    "SELECT pg_backup_start('s2f5')",
    "SELECT pg_promote(false)",
    "SELECT pg_wal_replay_pause()",
    "SELECT pg_stat_reset()",
    "SELECT pg_stat_reset_shared('bgwriter')",
    "SELECT pg_catalog.pg_stat_reset_single_table_counters('pg_class'::regclass)",
    "SELECT pg_export_snapshot()",
    "SELECT pg_log_backend_memory_contexts(pg_backend_pid())",
    "SELECT setseed(0.5)",
    "SELECT heap_force_kill('s2f5_victim'::regclass, ARRAY['(0,1)','(0,2)']::tid[])",
    "SELECT heap_force_freeze('s2f5_victim'::regclass, ARRAY['(0,3)']::tid[])",
    "SELECT ('s2f5_victim'::regclass).pg_truncate_visibility_map",
    "SELECT pg_buffercache_evict(1)",
    "SELECT dblink_connect('dbname=postgres')",
  ],
  mysql: [
    "SELECT innodb_set_open_files_limit(3999)",
    "SELECT asynchronous_connection_failover_reset()",
    "SELECT asynchronous_connection_failover_add_source('s2f5', 'example.invalid', 3306, '', 50)",
    "SELECT innodb_redo_log_archive_stop()",
  ],
};

const ALLOWED = {
  postgres: [
    "SELECT (a).city, t.system, t.name FROM s2f5_people t",
    "SELECT ((a).zip).code FROM s2f5_people",
    "SELECT count(*), max(t.name) FROM s2f5_people t",
    "SELECT random() < 2, clock_timestamp() IS NOT NULL, gen_random_uuid() IS NOT NULL",
    "SELECT pg_relation_size('s2f5_people') >= 0, pg_stat_get_numscans('s2f5_people'::regclass) >= 0",
    "SELECT pg_is_in_recovery(), pg_current_wal_lsn() IS NOT NULL",
    "SELECT digest('x', 'sha256') IS NOT NULL, gen_random_bytes(4) IS NOT NULL",
  ],
  mysql: ["SELECT COUNT(*), NOW() IS NOT NULL, UUID() IS NOT NULL, LENGTH('x')"],
};

const SETUP = {
  postgres: [
    "CREATE EXTENSION IF NOT EXISTS pg_surgery",
    "CREATE EXTENSION IF NOT EXISTS pg_visibility",
    "CREATE EXTENSION IF NOT EXISTS pg_buffercache",
    "CREATE EXTENSION IF NOT EXISTS dblink",
    "CREATE EXTENSION IF NOT EXISTS pgcrypto",
    "DROP TABLE IF EXISTS s2f5_victim",
    "CREATE TABLE s2f5_victim AS SELECT g AS id FROM generate_series(1, 3) g",
    "DROP TABLE IF EXISTS s2f5_people",
    "DROP TYPE IF EXISTS s2f5_addr",
    "DROP TYPE IF EXISTS s2f5_zip",
    "CREATE TYPE s2f5_zip AS (code text)",
    "CREATE TYPE s2f5_addr AS (city text, zip s2f5_zip)",
    "CREATE TABLE s2f5_people (name text, system text, a s2f5_addr)",
    "INSERT INTO s2f5_people VALUES ('Ada', 'x', ROW('Paris', ROW('75001')))",
  ],
  mysql: [],
};

/** Server state each denied statement would have changed, read through the admin connection. */
const STATE = {
  postgres: `SELECT (SELECT count(*) FROM pg_replication_slots WHERE slot_name LIKE 's2f5%')::int AS slots,
    (SELECT count(*) FROM pg_replication_origin WHERE roname LIKE 's2f5%')::int AS origins,
    (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory')::int AS locks,
    (SELECT count(*) FROM s2f5_victim)::int AS victims`,
  mysql: `SELECT @@innodb_open_files AS files,
    (SELECT COUNT(*) FROM mysql.replication_asynchronous_connection_failover) AS sources`,
};

for (const engine of ["postgres", "mysql"] as const) {
  const url = process.env[engine === "postgres" ? "POLARIS_TEST_PG_URL" : "POLARIS_TEST_MYSQL_URL"];

  test.skipIf(!url)(
    `${engine}: the read path refuses functions that act outside the transaction`,
    async () => {
      const { connection } = parseConnection({
        name: "fg",
        url: Redacted.make(url!),
        foundIn: { kind: "manual" },
      })!;

      const source = new DataSource({
        id: `fg-${engine}`,
        name: "fg",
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

      const run = (sql: string) =>
        executeRead(
          pools,
          { source, connection, sql, timeoutMs: 30000, limit: 200 },
          new AbortController().signal
        );

      try {
        for (const statement of SETUP[engine]) await admin.unsafe(statement);
        const before: unknown = await admin.unsafe(STATE[engine]);

        const ran: string[] = [];

        for (const sql of DENIED[engine]) {
          const refused = await run(sql).then(
            () => false,
            (error) => error instanceof DataError && error.code === "E-DATA-READ-ONLY"
          );

          if (!refused) ran.push(sql);
        }

        expect(ran).toEqual([]);

        const after: unknown = await admin.unsafe(STATE[engine]);
        expect(after).toEqual(before);

        for (const sql of ALLOWED[engine])
          expect((await run(sql)).rows.length, sql).toBeGreaterThan(0);

        if (engine === "postgres")
          expect((await run("SELECT (a).city FROM s2f5_people")).rows).toEqual([["Paris"]]);
      } finally {
        if (engine === "postgres") {
          await admin.unsafe("DROP TABLE IF EXISTS s2f5_people, s2f5_victim");
          await admin.unsafe("DROP TYPE IF EXISTS s2f5_addr");
          await admin.unsafe("DROP TYPE IF EXISTS s2f5_zip");
        }

        await pools.close();
        await admin.close({ timeout: 0 });
      }
    },
    60000
  );
}

const pgUrl = process.env.POLARIS_TEST_PG_URL;

test.skipIf(!pgUrl)(
  "postgres: a SECURITY DEFINER function owned by a role the reader can't use is refused",
  async () => {
    const id = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    const [owner, reader] = [`fg_owner_${id}`, `fg_reader_${id}`];
    const admin = new SQL(pgUrl!);
    const readerUrl = new URL(pgUrl!);
    readerUrl.username = reader;
    readerUrl.password = "fg-pass";

    const { connection } = parseConnection({
      name: "fg",
      url: Redacted.make(readerUrl.toString()),
      foundIn: { kind: "manual" },
    })!;

    const source = new DataSource({
      id: "fg-secdef",
      name: "fg",
      engine: "postgres",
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

    const run = (sql: string) =>
      executeRead(
        pools,
        { source, connection, sql, timeoutMs: 30000, limit: 200 },
        new AbortController().signal
      );

    try {
      await admin.unsafe(`CREATE ROLE ${owner} NOLOGIN IN ROLE pg_read_server_files`);
      await admin.unsafe(`CREATE ROLE ${reader} LOGIN PASSWORD 'fg-pass'`);
      await admin.unsafe(`GRANT CREATE ON SCHEMA public TO ${owner}, ${reader}`);
      const session = await admin.reserve();

      try {
        await session.unsafe(`SET ROLE ${owner}`);
        await session.unsafe(
          `CREATE FUNCTION public.${owner}_f() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 7'`
        );
        await session.unsafe(`SET ROLE ${reader}`);
        await session.unsafe(
          `CREATE FUNCTION public.${reader}_f() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 8'`
        );
      } finally {
        await session.unsafe("RESET ROLE");
        session.release();
      }

      await Promise.resolve(
        expect(run(`SELECT public.${owner}_f()`)).rejects.toMatchObject({
          code: "E-DATA-READ-ONLY",
        })
      );
      expect((await run(`SELECT ${reader}_f()`)).rows).toEqual([[8]]);
    } finally {
      await pools.close();
      await admin.unsafe(`DROP FUNCTION IF EXISTS public.${owner}_f(), public.${reader}_f()`);
      await admin.unsafe(`REVOKE ALL ON SCHEMA public FROM ${owner}, ${reader}`).catch(() => {});
      await admin.unsafe(`DROP ROLE IF EXISTS ${owner}`);
      await admin.unsafe(`DROP ROLE IF EXISTS ${reader}`);
      await admin.close({ timeout: 0 });
    }
  },
  60000
);
