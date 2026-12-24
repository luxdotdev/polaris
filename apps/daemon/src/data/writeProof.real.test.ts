/** An approved write changes the rows and values its card showed, or nothing (V-558). */
import { expect, test } from "bun:test";
import type { DataValue } from "@polaris/protocol";
import { databaseUrl, writeFixture } from "./writeFixes.testing.ts";

const NOT_PREVIEWED = "Not previewed: this statement can pick other rows or values";

type Fixture = ReturnType<typeof writeFixture>;

interface Preview {
  readonly affected: number;
  readonly identity?: string;
  readonly changes?: string;
}

/** The approved run of `sql`, held to its preview. */
const approved = (
  f: Fixture,
  preview: Preview,
  sql: string,
  params: ReadonlyArray<DataValue> = []
) =>
  f.write(
    sql,
    {
      dryRun: false,
      previewed: true,
      expected: preview.affected,
      expectedIdentity: preview.identity,
      ...(preview.changes === undefined ? undefined : { expectedChanges: preview.changes }),
    },
    params
  );

const rows = async (f: Fixture, sql = `SELECT id FROM ${f.name} ORDER BY id`) =>
  Array.from(await f.admin.unsafe<Array<{ id?: number; v?: number; w?: number }>>(sql));

const onDatabase = (
  engine: "postgres" | "mysql",
  name: string,
  work: (fixture: Fixture) => Promise<void>
) =>
  test.skipIf(!databaseUrl(engine))(
    `${engine}: ${name}`,
    async () => {
      const f = writeFixture(engine);

      try {
        await work(f);
      } finally {
        await f.admin.unsafe(`DROP TABLE IF EXISTS ${f.name}, ${f.name}_b`);

        if (engine === "postgres") await f.admin.unsafe(`DROP VIEW IF EXISTS ${f.name}_v`);
        await f.close();
      }
    },
    60_000
  );

/** Row 1 while a preview reads its rows, row 2 once the write itself runs. */
const PICK = "CASE WHEN current_query() ILIKE ANY('{DELETE%,UPDATE%}') THEN 2 ELSE 1 END";

/** The same through a view, where no function name gives it away. */
const pickView = (f: Fixture) => `CREATE VIEW ${f.name}_v AS SELECT ${PICK} AS id`;

onDatabase(
  "postgres",
  "a WHERE that reads its own statement can't delete a row the card hid",
  async (f) => {
    await f.admin.unsafe(`CREATE TABLE ${f.name}(id int PRIMARY KEY, note text)`);
    await f.admin.unsafe(`INSERT INTO ${f.name} VALUES (1,'decoy'),(2,'target')`);

    await f.admin.unsafe(pickView(f));

    for (const where of [PICK, `(SELECT id FROM ${f.name}_v)`]) {
      const sql = `DELETE FROM ${f.name} WHERE id = ${where}`;
      const preview = await f.write(sql);
      expect(preview, sql).toMatchObject({ previewed: false, before: [], affected: 0 });
      expect(preview.note, sql).toStartWith(NOT_PREVIEWED);
      // A card from before this check, approved now, still can't reach the other row.
      await Promise.resolve(
        expect(f.write(sql, { dryRun: false, expected: 1 }), sql).rejects.toThrow("rolled back")
      );
    }

    expect(await rows(f)).toEqual([{ id: 1 }, { id: 2 }]);
  }
);

onDatabase(
  "postgres",
  "a WHERE over the server's activity deletes the row it showed",
  async (f) => {
    await f.admin.unsafe(`CREATE TABLE ${f.name}(id int PRIMARY KEY)`);
    await f.admin.unsafe(`INSERT INTO ${f.name} VALUES (1),(2)`);
    // The server keeps one snapshot of the view for the whole transaction.
    const sql = `DELETE FROM ${f.name} WHERE id = CASE WHEN EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid = pg_backend_pid() AND query ILIKE 'DELETE%') THEN 2 ELSE 1 END`;
    const preview = await f.write(sql);
    expect(preview).toMatchObject({ previewed: true, affected: 1, before: [[1]] });
    await approved(f, preview, sql);
    expect(await rows(f)).toEqual([{ id: 2 }]);
  }
);

onDatabase("postgres", "a table without a primary key is held to its rows too", async (f) => {
  await f.admin.unsafe(`CREATE TABLE ${f.name}(id int, v int)`);
  await f.admin.unsafe(`INSERT INTO ${f.name} VALUES (1,0),(2,0)`);
  await f.admin.unsafe(pickView(f));

  for (const sql of [
    `DELETE FROM ${f.name} WHERE id = (SELECT id FROM ${f.name}_v)`,
    `UPDATE ${f.name} SET v = 9 WHERE id = (SELECT id FROM ${f.name}_v)`,
  ])
    expect((await f.write(sql)).previewed, sql).toBe(false);

  const plain = `UPDATE ${f.name} SET v = v + 1 WHERE id = 2 -- the second`;
  const preview = await f.write(plain);
  expect(preview).toMatchObject({ previewed: true, affected: 1 });
  await approved(f, preview, plain);
  expect(await rows(f, `SELECT id, v FROM ${f.name} ORDER BY id`)).toEqual([
    { id: 1, v: 0 },
    { id: 2, v: 1 },
  ]);
});

for (const engine of ["postgres", "mysql"] as const) {
  const pg = engine === "postgres";
  const p = (n: number) => (pg ? `$${n}` : "?");

  onDatabase(engine, "values that vary by run ask to run without a preview", async (f) => {
    await f.admin.unsafe(
      `CREATE TABLE ${f.name}(id int PRIMARY KEY, v double precision, at timestamp NULL)`
    );
    await f.admin.unsafe(`INSERT INTO ${f.name}(id,v) VALUES (1,0),(2,0)`);
    const random = pg ? "random()" : "RAND()";

    for (const sql of [
      `UPDATE ${f.name} SET v = ${random}`,
      `DELETE FROM ${f.name} WHERE ${random} < 0.5`,
      `INSERT INTO ${f.name}(id,v) VALUES (3, ${random})`,
      // One row's time would leave the other row's own value unchecked.
      `INSERT INTO ${f.name}(id,at) VALUES (3, now()), (4, '2020-01-01')`,
      ...(pg
        ? [
            `UPDATE ${f.name} SET v = extract(epoch FROM clock_timestamp())`,
            `UPDATE ${f.name} SET v = (VALUES (extract(epoch FROM clock_timestamp())))`,
            `UPDATE ${f.name} SET v = coalesce((SELECT 1 WHERE false), extract(epoch FROM now()))`,
            `INSERT INTO ${f.name}(id,v) (VALUES (3, extract(epoch FROM clock_timestamp())))`,
            `INSERT INTO ${f.name}(id,v) SELECT 3, n FROM extract(epoch FROM clock_timestamp()) n`,
          ]
        : [
            `UPDATE ${f.name} SET v = CONNECTION_ID()`,
            `DELETE FROM ${f.name} WHERE id = @@pseudo_thread_id`,
            `DELETE FROM ${f.name} WHERE id = LAST_INSERT_ID()`,
          ]),
    ]) {
      const preview = await f.write(sql);
      expect(preview, sql).toMatchObject({ previewed: false, affected: 0 });
      expect(preview.note, sql).toStartWith(NOT_PREVIEWED);
    }

    const sql = `UPDATE ${f.name} SET v = ${random} WHERE id = 1`;
    expect(await f.write(sql, { dryRun: false, previewed: false })).toMatchObject({ affected: 1 });
    expect(await rows(f, `SELECT id FROM ${f.name} WHERE v > 0`)).toEqual([{ id: 1 }]);
  });

  onDatabase(engine, "a value that changed after the preview rolls the write back", async (f) => {
    await f.admin.unsafe(`CREATE TABLE ${f.name}(id int PRIMARY KEY, v int, w int)`);
    await f.admin.unsafe(`INSERT INTO ${f.name} VALUES (1,10,0),(2,20,0)`);
    const update = `UPDATE ${f.name} SET v = v + w WHERE id = 1`;
    const remove = `DELETE FROM ${f.name} WHERE id = 2`;
    const updating = await f.write(update);
    const removing = await f.write(remove);
    await f.admin.unsafe(`UPDATE ${f.name} SET w = 5`);

    for (const [preview, sql] of [
      [updating, update],
      [removing, remove],
    ] as const)
      await Promise.resolve(
        expect(approved(f, preview, sql), sql).rejects.toThrow(
          "The rows' values are no longer the ones previewed. The transaction was rolled back."
        )
      );

    expect(await rows(f, `SELECT * FROM ${f.name} ORDER BY id`)).toEqual([
      { id: 1, v: 10, w: 5 },
      { id: 2, v: 20, w: 5 },
    ]);
    await approved(f, await f.write(update), update);
    await approved(f, await f.write(remove), remove);
    expect(await rows(f, `SELECT * FROM ${f.name}`)).toEqual([{ id: 1, v: 15, w: 5 }]);
  });

  onDatabase(
    engine,
    "a time or a fresh id keeps its preview, and is marked as set by the run",
    async (f) => {
      await f.admin.unsafe(
        `CREATE TABLE ${f.name}(id varchar(64) PRIMARY KEY, v int, at ${pg ? "timestamptz" : "datetime(6)"})`
      );
      await f.admin.unsafe(
        `INSERT INTO ${f.name} VALUES ('a',0,'2020-01-01'),('b',0,'2020-01-01')`
      );

      const later = pg ? "now() + interval '30 days'" : "NOW(6) + INTERVAL 30 DAY";
      const update = `UPDATE ${f.name} SET v = 1, at = ${later} WHERE at < ${pg ? "now()" : "NOW()"} AND id = 'a'`;
      const insert = `INSERT INTO ${f.name}(id, v, at) VALUES (${pg ? "pg_catalog.gen_random_uuid()" : "UUID()"}, 7, CURRENT_TIMESTAMP)`;

      for (const [sql, filled] of [
        [update, ["at"]],
        [insert, ["id", "at"]],
      ] as const) {
        const preview = await f.write(sql);
        expect(preview, sql).toMatchObject({
          previewed: true,
          affected: 1,
          databaseFilledColumns: filled,
        });
        expect((await approved(f, preview, sql)).affected, sql).toBe(1);
      }

      expect(await rows(f, `SELECT v FROM ${f.name} ORDER BY v`)).toEqual([
        { v: 0 },
        { v: 1 },
        { v: 7 },
      ]);
    }
  );

  onDatabase(engine, "ordinary writes keep their preview whatever the key's type", async (f) => {
    const keys: ReadonlyArray<readonly [string, string, string]> = [
      ["bigint", "9007199254740993", "9007199254740992"],
      ["decimal(30,2)", "90071992547409930.01", "90071992547409930.02"],
      ["varchar(40)", "'déjà vu '", "'x''y'"],
      [pg ? "timestamptz" : "datetime(6)", "'2026-01-02 03:04:05.000006'", "'2026-01-02'"],
      ["date", "'2026-01-02'", "'2026-01-03'"],
      ...(pg
        ? ([
            [
              "uuid",
              "'00000000-0000-4000-8000-000000000001'",
              "'00000000-0000-4000-8000-000000000002'",
            ],
            ["bytea", "'\\x00ff'", "'\\x01'"],
          ] as const)
        : ([
            ["varbinary(8)", "0x00ff", "0x01"],
            ["varchar(40) CHARACTER SET latin1", "'déjà'", "'vu'"],
            ["enum('one','two')", "'one'", "'two'"],
            ["bigint unsigned", "18446744073709551615", "18446744073709551614"],
          ] as const)),
    ];

    for (const [type, first, second] of keys) {
      // A name of its own: the pooled connection remembers a statement's parameter types.
      const t = `${f.name}_${keys.findIndex((key) => key[0] === type)}`;

      await f.admin.unsafe(`CREATE TABLE ${t}(k ${type}, part int, v int, PRIMARY KEY (k, part))`);
      await f.admin.unsafe(`INSERT INTO ${t} VALUES (${first},1,0),(${second},1,0)`);
      const update = `UPDATE ${t} SET v = ${p(1)} WHERE k = ${first} OR v = ${p(2)} -- both`;
      const updating = await f.write(update, {}, [4, 0]);
      expect(updating, type).toMatchObject({ previewed: true, affected: 2 });
      expect(updating.after, type).toHaveLength(2);
      // Each row beside itself, however close the two keys are.
      expect(
        updating.after.map(([key]) => key),
        type
      ).toEqual(updating.before.map(([key]) => key));
      await approved(f, updating, update, [4, 0]);
      const remove = `DELETE FROM ${t} WHERE v = 4 AND k = ${second}`;
      const removing = await f.write(remove);
      expect(removing, type).toMatchObject({ previewed: true, affected: 1 });
      await approved(f, removing, remove);
      expect(await rows(f, `SELECT v FROM ${t}`), type).toEqual([{ v: 4 }]);
      await f.admin.unsafe(`DROP TABLE ${t}`);
    }
  });

  onDatabase(engine, "ten thousand rows, no row and the whole table still preview", async (f) => {
    await f.admin.unsafe(`CREATE TABLE ${f.name}(id bigint PRIMARY KEY, v int)`);
    await f.admin.unsafe(
      `INSERT INTO ${f.name} VALUES ${Array.from({ length: 10_000 }, (_, i) => `(${i},0)`).join(",")}`
    );

    for (const [sql, affected] of [
      [`UPDATE ${f.name} SET v = 1`, 10_000],
      [`DELETE FROM ${f.name} WHERE id < 0`, 0],
      [`DELETE FROM ${f.name}`, 10_000],
    ] as const) {
      const preview = await f.write(sql);
      expect(preview, sql).toMatchObject({ previewed: true, affected });
      expect((await approved(f, preview, sql)).affected, sql).toBe(affected);
    }

    expect(await rows(f)).toEqual([]);
  });
}

onDatabase(
  "mysql",
  "without a key, only a write over the row's own columns is previewed",
  async (f) => {
    await f.admin.unsafe(`CREATE TABLE ${f.name}(id int, v int)`);
    await f.admin.unsafe(`INSERT INTO ${f.name} VALUES (1,0),(2,0)`);

    await f.admin.unsafe(`CREATE TABLE ${f.name}_b(id int)`);

    for (const where of [
      "id = ABS(-1)",
      "id = (SELECT 1)",
      `id = (TABLE ${f.name}_b)`,
      "CURRENT_DATE > '2020-01-01'",
    ])
      expect((await f.write(`DELETE FROM ${f.name} WHERE ${where}`)).previewed, where).toBe(false);

    for (const value of ["(SELECT 1)", `(TABLE ${f.name}_b)`, "ABS(v)"])
      expect((await f.write(`UPDATE ${f.name} SET v = ${value}`)).previewed, value).toBe(false);

    const sql = `DELETE FROM ${f.name} WHERE id = 1 AND v < 5`;
    const preview = await f.write(sql);
    expect(preview).toMatchObject({ previewed: true, affected: 1 });
    await approved(f, preview, sql);
    expect(await rows(f)).toEqual([{ id: 2 }]);
  }
);

onDatabase("mysql", "a column the UPDATE sets by itself is marked as set by the run", async (f) => {
  await f.admin.unsafe(
    `CREATE TABLE ${f.name}(id int PRIMARY KEY, v int, day date AS (CAST(\`At\` AS DATE)) STORED, \`At\` datetime(6) DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6), made datetime(6) DEFAULT CURRENT_TIMESTAMP(6))`
  );
  await f.admin.unsafe(`INSERT INTO ${f.name}(id, v) VALUES (1,0),(2,0),(3,0)`);

  const cases: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    [`UPDATE ${f.name} SET v=v+1 WHERE id=2`, ["day", "At"]],
    [`UPDATE ${f.name} SET v=v+1, at=NOW(6) WHERE id=2`, ["day", "At"]],
    [`UPDATE ${f.name} SET v=v+1, at='2026-01-02' WHERE id=2`, []],
    [`DELETE FROM ${f.name} WHERE id=2`, []],
  ];

  for (const [sql, filled] of cases) {
    const preview = await f.write(sql);
    expect(preview, sql).toMatchObject({ previewed: true, databaseFilledColumns: filled });
    expect((await approved(f, preview, sql)).affected, sql).toBe(1);
  }
});

onDatabase(
  "postgres",
  "a column computed from a time is marked as set by the run too",
  async (f) => {
    await f.admin.unsafe(
      `CREATE TABLE ${f.name}(id int PRIMARY KEY, v int, "At" timestamp, day date GENERATED ALWAYS AS ("At"::date) STORED, twice int GENERATED ALWAYS AS (v * 2) STORED)`
    );
    await f.admin.unsafe(`INSERT INTO ${f.name}(id, v) VALUES (1,0)`);
    const sql = `UPDATE ${f.name} SET v=1, "At"=now()`;
    const preview = await f.write(sql);
    expect(preview).toMatchObject({ previewed: true, databaseFilledColumns: ["At", "day"] });
    expect((await approved(f, preview, sql)).affected).toBe(1);
  }
);
