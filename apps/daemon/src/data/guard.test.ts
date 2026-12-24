import { expect, test } from "bun:test";
import { attributeNames, functionCalls, guardSql, sqlTokens } from "./guard.ts";
import { mysqlMatrix } from "./guard.matrix.ts";

for (const [sql, sqlMode, allowed] of mysqlMatrix) {
  test(`MySQL recorded guard: ${sql}`, () => {
    const run = () => guardSql(sql, { engine: "mysql", sqlMode });

    if (allowed) expect(run).not.toThrow();
    else expect(run).toThrow(expect.objectContaining({ code: "E-DATA-READ-ONLY" }));
  });
}

for (const sql of [
  "SELECT 1; COMMIT; UPDATE probe SET v=1",
  "SELECT 1;;",
  "SELECT 'unclosed",
  "/* unclosed",
  "SELECT $tag$unclosed",
])
  test(`Postgres rejects ${sql}`, () => {
    expect(() => guardSql(sql, { engine: "postgres" })).toThrow();
  });

for (const sql of [
  "SELECT ';' AS value; /* tail */",
  "SELECT $$; COMMIT; UPDATE probe$$;",
  "SELECT $tag$;$tag$; -- tail",
  "SELECT E'escaped\\\'; still quoted';",
  "SELECT 1 /* outer /* nested ; */ done */;",
])
  test(`Postgres accepts quoted semicolon: ${sql}`, () => {
    expect(() => guardSql(sql, { engine: "postgres" })).not.toThrow();
  });

test("MySQL refuses ambiguous input when sql_mode cannot be read", () => {
  for (const sql of [String.raw`SELECT '\\'`, 'SELECT "x"'])
    expect(() => guardSql(sql, { engine: "mysql", sqlMode: null })).toThrow();
  expect(guardSql("SELECT 1", { engine: "mysql", sqlMode: null }).keyword).toBe("SELECT");
});

test("MySQL ANSI_QUOTES identifiers do not have backslash escapes", () => {
  expect(() =>
    guardSql(String.raw`SELECT 1 AS "x\"; DROP TABLE probe; -- "`, {
      engine: "mysql",
      sqlMode: "ANSI_QUOTES",
    })
  ).toThrow();
});

test("Postgres standard_conforming_strings changes quote termination", () => {
  const sql = String.raw`SELECT '\'; SELECT 2 -- '`;
  expect(() => guardSql(sql, { engine: "postgres", standardConformingStrings: true })).toThrow();
  expect(() =>
    guardSql(sql, { engine: "postgres", standardConformingStrings: false })
  ).not.toThrow();
});

test("only a terminator outside literals is removed for nesting", () => {
  expect(guardSql("SELECT ';'; -- tail", { engine: "postgres" }).sql).toBe("SELECT ';'");
});

for (const name of [
  "pg_terminate_backend",
  "pg_cancel_backend",
  "pg_reload_conf",
  "pg_rotate_logfile",
  "pg_read_binary_file",
  "pg_ls_dir",
  "pg_stat_file",
  "lo_export",
  "dblink_exec",
  "postgres_fdw_disconnect",
  "pg_notify",
  "pg_advisory_lock",
  "pg_try_advisory_lock",
  "set_config",
  "txid_current",
  "pg_current_xact_id",
  "pg_sleep",
  "pg_sleep_for",
  "pg_sleep_until",
  "pg_logical_emit_message",
  "query_to_xml",
  "pg_file_write",
])
  test(`refuses side-effect function ${name}, including quoted and commented calls`, () => {
    for (const sql of [
      `SELECT ${name}()`,
      `SELECT ${name.toUpperCase()}()`,
      `SELECT "${name}"()`,
      `SELECT pg_catalog."${name}" /* gap */ ()`,
      `SELECT PG_CATALOG.${name.toUpperCase()} -- gap\n ()`,
    ])
      for (const write of [false, true])
        expect(() => guardSql(sql, { engine: "postgres" }, write)).toThrow(
          expect.objectContaining({ code: "E-DATA-READ-ONLY" })
        );
    expect(() =>
      guardSql(`SELECT '${name}()' /* ${name}() */`, { engine: "postgres" })
    ).not.toThrow();
  });

for (const name of [
  "GET_LOCK",
  "RELEASE_LOCK",
  "RELEASE_ALL_LOCKS",
  "IS_FREE_LOCK",
  "IS_USED_LOCK",
  "BENCHMARK",
  "SLEEP",
  "WAIT_FOR_EXECUTED_GTID_SET",
  "WAIT_UNTIL_SQL_THREAD_AFTER_GTIDS",
  "SOURCE_POS_WAIT",
  "MASTER_POS_WAIT",
])
  test(`MySQL refuses ${name} through reads and execute`, () => {
    for (const write of [false, true])
      expect(() =>
        guardSql(`SELECT \`${name}\` /* gap */ ()`, { engine: "mysql", sqlMode: "" }, write)
      ).toThrow();
    expect(() => guardSql(`SELECT '${name}()'`, { engine: "mysql", sqlMode: "" })).not.toThrow();
  });

test("backend identity remains available", () => {
  expect(() => guardSql("SELECT pg_backend_pid()", { engine: "postgres" })).not.toThrow();
});

test("shared-lock token sequences ignore comments but not literals", () => {
  for (const sql of ["SELECT 1 FOR/**/SHARE", "SELECT 1 LOCK -- comment\n IN SHARE MODE"])
    expect(() => guardSql(sql, { engine: "mysql", sqlMode: "" })).toThrow();
  expect(() => guardSql("SELECT 'FOR SHARE'", { engine: "mysql", sqlMode: "" })).not.toThrow();
});

test("Postgres reads refuse every row-locking clause; writes and literals keep them", () => {
  const pg = { engine: "postgres" } as const;

  for (const clause of ["FOR SHARE", "FOR KEY SHARE", "FOR NO KEY UPDATE", "FOR UPDATE"]) {
    const sql = `SELECT id FROM t ${clause.replace(" ", " /* gap */ ")} OF t`;
    expect(() => guardSql(sql, pg)).toThrow(expect.objectContaining({ code: "E-DATA-READ-ONLY" }));
    expect(() => guardSql(sql, pg, true)).not.toThrow();
  }

  expect(() => guardSql("SELECT 'FOR SHARE', substring('ab' FROM 1 FOR 1)", pg)).not.toThrow();
});

test("MySQL function names may start with $ or digits", () => {
  const mode = { engine: "mysql", sqlMode: "" } as const;

  expect(functionCalls("SELECT $evil(), 1_evil(), db.$x1(), 1e5, 0x1f", mode)).toEqual([
    { name: "$evil" },
    { name: "1_evil" },
    { name: "$x1", schema: "db" },
  ]);
});

test("MySQL user-variable assignment is refused before metadata probing", () => {
  for (const write of [false, true])
    expect(() =>
      guardSql("SELECT @x /* gap */ := 1", { engine: "mysql", sqlMode: "" }, write)
    ).toThrow();
  expect(() => guardSql("SELECT ':='", { engine: "mysql", sqlMode: "" })).not.toThrow();
});

test("MySQL lexes `--` comments as the server does around control characters and Unicode spaces", () => {
  const mode = { engine: "mysql", sqlMode: "" } as const;

  for (const sql of [
    "SELECT 1 --\u0001'\n , sleep(1) -- '",
    "SELECT id FROM t --\u0001'\n FOR SHARE -- '",
    "SELECT 1 --\u00a0x + sleep(1)\n FROM (SELECT 1 AS \u00a0x) t",
  ])
    expect(() => guardSql(sql, mode), JSON.stringify(sql)).toThrow(
      expect.objectContaining({ code: "E-DATA-READ-ONLY" })
    );

  expect(guardSql("SELECT 1 --\tsleep(1)", mode).keyword).toBe("SELECT");
});

test("Postgres attribute notation names every identifier after a dot as a possible call", () => {
  const pg = { engine: "postgres" } as const;

  for (const [sql, names] of [
    ["SELECT ('/etc/hostname').pg_read_file", ["pg_read_file"]],
    ["SELECT ( '.' ) . /* gap */ \"pg_ls_dir\"", ["pg_ls_dir"]],
    ["SELECT (x.a).pg_ls_dir.length FROM x", ["a", "pg_ls_dir", "length"]],
    ["SELECT pg_catalog.pg_sleep(1), 'a.pg_sleep', \"a.b\" FROM t", []],
    ["SELECT 1 -- (x).pg_sleep", []],
  ] as const)
    expect(attributeNames(sql, pg)).toEqual([...names]);

  expect(attributeNames("SELECT t.a FROM t", { engine: "mysql", sqlMode: "" })).toEqual([]);
});

const mysql = { engine: "mysql", sqlMode: "" } as const;

for (const sql of [
  "SELECT * FROM t WHERE id<1.5FOR SHARE",
  "SELECT * FROM t WHERE id<1e5FOR SHARE",
  "SELECT * FROM t WHERE id<1e+5FOR SHARE",
  "SELECT * FROM t WHERE id<.5e1LOCK IN SHARE MODE",
  "SELECT * FROM t WHERE id<1.LOCK IN SHARE MODE",
])
  test(`V-295: MySQL refuses a lock clause glued to a number: ${sql}`, () => {
    expect(() => guardSql(sql, mysql)).toThrow(
      expect.objectContaining({ code: "E-DATA-READ-ONLY" })
    );
  });

test("V-295: MySQL numbers end where sql_lex.cc ends them", () => {
  const tokens = sqlTokens("SELECT 1e5x, 1.5FOR, .5e1LOCK, 1eFOR, 0x1F, t.5e1, 12", mysql);

  expect(tokens.map((t) => t.token)).toEqual(
    ["SELECT", "1e5", "X", ",", "1.5", "FOR", ",", ".5e1", "LOCK", ",", "1EFOR", ","].concat([
      "0X1F",
      ",",
      "T",
      ".",
      "5E1",
      ",",
      "12",
    ])
  );
});

for (const sql of [
  "SELECT ínnodb_set_open_files_limit(3999)",
  "SELECT asynchronous_connection_failover_resét()",
  "SELECT aſynchronous_connection_failover_reset()",
])
  test(`V-296: MySQL refuses a non-ASCII function name: ${sql}`, () => {
    expect(() => guardSql(sql, mysql)).toThrow(
      expect.objectContaining({ code: "E-DATA-READ-ONLY" })
    );
  });

for (const sql of [
  "UPDATE t SET a = pg_switch_wal()",
  "UPDATE t SET a = pg_create_physical_replication_slot('s', true)",
  "UPDATE t SET a = pg_stat_reset_shared('bgwriter')",
  "UPDATE t SET a = setval('s', 1)",
])
  test(`V-300: Postgres writes refuse out-of-transaction admin functions: ${sql}`, () => {
    expect(() => guardSql(sql, { engine: "postgres" }, true)).toThrow(
      expect.objectContaining({ code: "E-DATA-READ-ONLY" })
    );
  });

test("PostgreSQL identifiers are cut to 63 bytes, as the server cuts them (V-312)", () => {
  const mode = { engine: "postgres", standardConformingStrings: true } as const;
  const long = "f".repeat(63);
  const accented = `${"f".repeat(62)}é`;

  expect(functionCalls(`SELECT ${long}extra(), "${long}Extra"(1)`, mode)).toEqual([
    { name: long },
    { name: long },
  ]);
  // The 63rd byte would split the é, so the whole character goes.
  expect(functionCalls(`SELECT ${accented}()`, mode)).toEqual([{ name: "f".repeat(62) }]);
  expect(functionCalls(`SELECT ${long}extra()`, { engine: "mysql", sqlMode: "" })).toEqual([
    { name: `${long}extra` },
  ]);
});
