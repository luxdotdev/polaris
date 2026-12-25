/** Opt-in: no error an agent's call meets quotes a row, on disposable PostgreSQL and MySQL (V-525). */
import { expect, test } from "bun:test";
import { DataError } from "@polaris/protocol";
import { executeRead } from "./execution.ts";
import { databaseUrl, writeFixture } from "./writeFixes.testing.ts";

const SECRET = "S3CRET";

type Fixture = ReturnType<typeof writeFixture>;

const read = ({ pools, source, connection, signal }: Fixture, sql: string, redact: boolean) =>
  executeRead(pools, { source, connection, sql, params: [], limit: 20, redact }, signal);

/** As the agent's call meets it: the preview, or the approved run of a write that has none. */
const writeOf = async (f: Fixture, sql: string) => {
  const preview = await f.write(sql);

  if (preview.previewed === false) await f.write(sql, { dryRun: false, previewed: false });
};

const failure = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (error) {
    if (error instanceof DataError) return error;
    throw error;
  }

  throw new Error("expected the statement to fail");
};

const setup = (t: string) => [
  `CREATE TABLE ${t}_wu(id int PRIMARY KEY, password varchar(50), ok varchar(50))`,
  `INSERT INTO ${t}_wu VALUES (1, '${SECRET} x', 'a'), (2, '${SECRET}', 'b')`,
  `CREATE TABLE ${t}_wt(id int PRIMARY KEY, p varchar(50) UNIQUE, n int CHECK (n > 0), s varchar(3))`,
  `INSERT INTO ${t}_wt VALUES (1, '${SECRET}', 1, 'a')`,
];

/** Statements that fail on a row's value, and what the agent reads instead. */
const LEAKS = {
  postgres: {
    reads: [
      ["SELECT password::int FROM $_wu", "isn't valid input for its type, type integer (22P02)"],
      ["SELECT password::uuid FROM $_wu", "(22P02)"],
      ["SELECT password::json FROM $_wu", "type json (22P02)"],
      ["SELECT password::regclass FROM $_wu WHERE id = 2", "(42P01)"],
      ["SELECT password::regtype FROM $_wu", "(42601)"],
      ["SELECT password::jsonpath FROM $_wu", "(42601)"],
      ["SELECT to_tsquery(password) FROM $_wu", "(42601)"],
      ["SELECT to_date(password, 'YYYY') FROM $_wu", "(22007)"],
      ["SELECT count(*) FROM $_wu WHERE password::numeric > 1", "type numeric (22P02)"],
      ["EXPLAIN ANALYZE SELECT password::int FROM $_wu", ""],
      ["SELECT $_raise()", "A table doesn't exist (42P01)"],
      // Its text can't say what it reads, so it fails as a catalog read would (V-560).
      ["SELECT $_dynamic()", "only shows known schema facts from database catalogs"],
    ],
    writes: [
      ["INSERT INTO $_wt SELECT 9, 'z', password::int, 'a' FROM $_wu", "type integer (22P02)"],
      ["INSERT INTO $_wt SELECT id + 5, password, 1, 'a' FROM $_wu", 'constraint "$_wt_p_key"'],
      ["INSERT INTO $_wt SELECT id + 5, password || 'q', -1, 'a' FROM $_wu", '_n_check"'],
      ["INSERT INTO $_wt SELECT id + 5, 'z', 1, password FROM $_wu", "too long"],
      ["UPDATE $_wt SET n = 2 WHERE p::int = 1", "type integer (22P02)"],
      ["DELETE FROM $_wt WHERE p::regtype IS NULL", "(42704)"],
    ],
  },
  mysql: {
    reads: [
      ["SELECT uuid_to_bin(password) FROM $_wu", "given a value it can't use (1411)"],
      ["SELECT json_extract('{}', password) FROM $_wu", "(3143)"],
      ["SELECT cast(password AS unsigned) - 5 FROM $_wu", "(1690)"],
      ["SELECT 'a' REGEXP concat(password, '(') FROM $_wu", "(3691)"],
    ],
    writes: [
      ["INSERT INTO $_wt SELECT id + 5, password, 1, 'a' FROM $_wu", "must be unique"],
      ["INSERT INTO $_wt SELECT 9, 'z', password, 'a' FROM $_wu", "valid for its column's type"],
      ["INSERT INTO $_wt SELECT 9, 'z', 1, password FROM $_wu", "(1265)"],
      ["INSERT INTO $_wt SELECT id + 5, password, -1, 'a' FROM $_wu WHERE id = 1", "(3819)"],
      ["UPDATE $_wt SET n = 2 WHERE CAST(p AS SIGNED) = 1", "(1292)"],
      ["DELETE FROM $_wt WHERE CAST(p AS SIGNED) = 1", "(1292)"],
    ],
  },
} as const;

/** Mistakes in the statement itself, which an agent must be able to fix from the message. */
const USEFUL = {
  postgres: [
    ["SELECT 1\nFROMM x", 'syntax error at or near "x" at line 2, position 16'],
    ['SELECT 1 x "Foo"', 'syntax error at or near ""Foo"" at line 1, position 12'],
    ["SELECT * FROM $_nope", 'relation "$_nope" does not exist at line 1, position 15'],
    ["SELECT nope FROM $_wu", 'column "nope" does not exist at line 1, position 8'],
    ["SELECT u.nope FROM $_wu u", "column u.nope does not exist at line 1, position 8"],
    ["SELECT nofn(1)", "function nofn(integer) does not exist at line 1, position 8"],
    ["SELECT 'abc'::int", 'invalid input syntax for type integer: "abc" at line 1, position 8'],
    ["SELECT * FROM $_wu GROUP BY ok", '.id" must appear in the GROUP BY clause'],
    ["SELECT 1 + 'a'::text", "operator does not exist: integer + text"],
  ],
  mysql: [
    ["SELECT 1\nFROMM x", "error in your SQL syntax near 'x' at line 2"],
    ["SELECT 1 +", "error in your SQL syntax at the end of the statement at line 1"],
    ["SELECT * FROM $_nope", "$_nope' doesn't exist"],
    ["SELECT nope FROM $_wu", "Unknown column 'nope' in 'field list'"],
    ["SELECT u.nope FROM $_wu u", "Unknown column 'u.nope' in 'field list'"],
    ["SELECT nofn(1)", "nofn does not exist"],
    ["SELECT id, id FROM $_wu", "Duplicate column name 'id'"],
  ],
} as const;

const USEFUL_WRITES = {
  postgres: [
    ["UPDATE $_wt SET nope = 1", 'column "nope" of relation "$_wt" does not exist at line 1'],
    ["INSERT INTO $_wt VALUES (1,2,3", "syntax error at end of input at line 1, position"],
  ],
  mysql: [
    ["UPDATE $_wt SET nope = 1", "Unknown column 'nope' in 'field list'"],
    ["INSERT INTO $_wt(id) VALUES (8) FOO", "error in your SQL syntax near 'FOO' at line 1"],
  ],
} as const;

const ENGINE_SETUP = {
  postgres: (t: string) => [
    `CREATE FUNCTION ${t}_raise() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE='42P01',
      MESSAGE=(SELECT password FROM ${t}_wu WHERE id=2), TABLE=(SELECT password FROM ${t}_wu WHERE id=2); END $$`,
    `CREATE FUNCTION ${t}_dynamic() RETURNS int LANGUAGE plpgsql AS $$ BEGIN
      EXECUTE (SELECT password FROM ${t}_wu WHERE id=2); RETURN 1; END $$`,
  ],
  mysql: () => [],
};

for (const engine of ["postgres", "mysql"] as const)
  test.skipIf(!databaseUrl(engine))(
    `${engine}: an agent's failed call keeps row values out and statement mistakes in`,
    async () => {
      const f = writeFixture(engine, "ae");
      const t = f.name.slice(0, 20);
      const named = (text: string) => text.replaceAll("$", t);

      try {
        for (const sql of [...setup(t), ...ENGINE_SETUP[engine](t)]) await f.admin.unsafe(sql);

        for (const [sql, says] of LEAKS[engine].reads) {
          const { message, fix } = await failure(read(f, named(sql), true));

          expect({ sql, leaked: `${message}${fix}`.includes(SECRET.slice(0, 4)) }).toEqual({
            sql,
            leaked: false,
          });
          expect(message).toContain(says);
        }

        for (const [sql, says] of LEAKS[engine].writes) {
          const { message, fix } = await failure(writeOf(f, named(sql)));

          expect({ sql, leaked: `${message}${fix}`.includes(SECRET.slice(0, 4)) }).toEqual({
            sql,
            leaked: false,
          });
          expect(message).toContain(named(says));
        }

        for (const [sql, says] of USEFUL[engine])
          expect((await failure(read(f, named(sql), true))).message).toContain(named(says));

        for (const [sql, says] of USEFUL_WRITES[engine])
          expect((await failure(f.write(named(sql)))).message).toContain(named(says));

        // The user's own read of the same data keeps the database's words.
        const own = engine === "postgres" ? "password::int" : "uuid_to_bin(password)";
        expect((await failure(read(f, `SELECT ${own} FROM ${t}_wu`, false))).message).toContain(
          SECRET
        );
      } finally {
        if (engine === "postgres") await f.admin.unsafe(`DROP FUNCTION ${t}_raise, ${t}_dynamic`);
        await f.admin.unsafe(`DROP TABLE IF EXISTS ${t}_wt, ${t}_wu`);
        await f.close();
      }
    },
    60000
  );
