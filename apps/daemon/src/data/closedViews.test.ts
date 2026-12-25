/** A MySQL or MariaDB catalog as a user without SHOW VIEW sees it, checked on a real server too. */
import { expect, test } from "bun:test";
import { closedNote } from "./closedViews.ts";
import { mysqlRelations, type CatalogReader } from "./readRelations.ts";
import { hiddenByClosedViews, hiddenColumns } from "./readVisibility.ts";

const MYSQL = { engine: "mysql", sqlMode: "" } as const;

interface Listed {
  readonly columns: ReadonlyArray<string>;
  /** Absent for a table, empty for a view whose definition the user can't read. */
  readonly view?: string | null;
  /** The user has privileges on columns only, so MySQL won't show how the table was made. */
  readonly byColumn?: boolean;
}

const table = (...columns: ReadonlyArray<string>): Listed => ({ columns });

const view = (definition: string | null, ...columns: ReadonlyArray<string>): Listed => ({
  columns,
  view: definition,
});

/** What MySQL 8.4 answers to SHOW CREATE TABLE, or its refusal. */
const created = (listed: Readonly<Record<string, Listed>>, sql: string) => {
  const name = sql.match(/`(\w+)`$/)![1]!;
  const { columns, byColumn } = listed[name]!;

  if (byColumn === true) throw new Error("SHOW command denied to user");
  const lines = columns.map((column) => `  \`${column}\` int DEFAULT '1' COMMENT 'a, \`b\` (c'`);

  return [
    {
      Table: name,
      "Create Table": `CREATE TABLE \`${name}\` (\n${lines.join(",")}\n,  KEY \`k\` (\`id\`))`,
    },
  ];
};

/** Answers the catalog reads `mysqlRelations` makes from what the user may see. */
const catalogOf = (
  listed: Readonly<Record<string, Listed>>,
  functions: Readonly<Record<string, string>> = {},
  sqlMode = ""
): CatalogReader => {
  const unsafe = async (sql: string, params: ReadonlyArray<string>) => {
    if (sql.startsWith("SHOW CREATE TABLE")) return created(listed, sql);

    return sql.includes("ROUTINES")
      ? Object.entries(functions)
          .filter(([name]) => params.includes(name))
          .map(([name, definition]) => ({
            schema_name: "app",
            name,
            type: "FUNCTION",
            sql_mode: sqlMode,
            definition,
          }))
      : Object.entries(listed)
          .filter(([name]) => params.includes(name))
          .flatMap(([name, { columns, view: definition }]) =>
            columns.map((column_name) => ({
              schema_name: "app",
              table_name: name,
              column_name,
              table_type: definition === undefined ? "BASE TABLE" : "VIEW",
              definition: definition ?? null,
            }))
          );
  };

  return { unsafe };
};

const read = async (tx: CatalogReader, sql: string, ...names: ReadonlyArray<string>) => {
  const catalog = await mysqlRelations(tx, sql, MYSQL);
  const columns = names.map((name) => ({ name }));

  return {
    hidden: hiddenColumns(sql, columns, MYSQL, catalog),
    note: hiddenByClosedViews(sql, columns, MYSQL, catalog)
      ? closedNote(catalog.closed ?? [])
      : undefined,
  };
};

const TABLES = {
  users: table("id", "email", "password"),
  orders: table("id", "status"),
};

test("a view whose definition the user can't read hides every column, and a table doesn't (V-521)", async () => {
  // MySQL and MariaDB give an empty definition; NULL is as closed.
  for (const definition of ["", null]) {
    const tx = catalogOf({ ...TABLES, leaky: view(definition, "id", "p") });

    for (const [sql, name] of [
      ["SELECT p FROM leaky", "p"],
      ["SELECT * FROM leaky", "p"],
      ["SELECT concat(p, '') AS email FROM leaky", "email"],
      ["WITH c AS (SELECT p FROM leaky) SELECT p FROM c", "p"],
      ["SELECT status FROM orders UNION ALL SELECT p FROM leaky", "status"],
    ] as const) {
      const { hidden, note } = await read(tx, sql, name);
      expect(hidden, sql).toEqual([true]);
      expect(note, sql).toContain("SHOW VIEW on app.leaky");
    }

    expect(await read(tx, "SELECT id, status s FROM orders", "id", "s")).toEqual({
      hidden: [false, false],
      note: undefined,
    });
    // The password is hidden by its own name, so nothing is said of the view.
    expect(
      await read(tx, "SELECT u.password FROM users u JOIN leaky l ON l.id = u.id", "password")
    ).toEqual({ hidden: [true], note: undefined });
  }
});

test("a view over one that is closed, or that isn't listed, is closed too (V-521)", async () => {
  const outer = view("select `app`.`leaky`.`p` AS `q` from `app`.`leaky`", "q");

  const deeper = view(
    "with `k` as (select `app`.`outer_v`.`q` AS `s` from `app`.`outer_v`) select `k`.`s` AS `r` from `k`",
    "r"
  );

  for (const behind of [{ leaky: view("", "id", "p") }, undefined]) {
    const tx = catalogOf({ ...TABLES, ...behind, outer_v: outer, deeper });

    for (const [sql, name] of [
      ["SELECT q FROM outer_v", "q"],
      ["SELECT r FROM deeper", "r"],
    ] as const) {
      const { hidden, note } = await read(tx, sql, name);
      expect(hidden, sql).toEqual([true]);
      expect(note, sql).toContain("SHOW VIEW on app.leaky");
    }
  }

  // A column the catalog keeps back from this user is as unknown as a table it does.
  const leaky = view(
    "select `app`.`users`.`id` AS `id`,`app`.`users`.`password` AS `p` from `app`.`users`",
    "id"
  );

  const { hidden } = await read(
    catalogOf({ ...TABLES, leaky, outer_v: outer }),
    "SELECT q FROM outer_v",
    "q"
  );

  expect(hidden).toEqual([true]);
});

test("a view the user can trace to its tables shows its columns", async () => {
  // As MySQL 8.4 writes a join, a derived table and the FROM of a function's arguments.
  const traced = view(
    "select `u`.`email` AS `mail`," +
      "trim(both 'x' from `app`.`o`.`status`) AS `st`,extract(year from `u`.`id`) AS `y` from " +
      "((`app`.`users` `u` join `app`.`orders` `o` on(((`app`.`o`.`id` = `u`.`id`) and " +
      "(concat(`app`.`o`.`status`,`u`.`email`) <> '')))) left join (select `app`.`orders`.`id` AS `did` " +
      "from `app`.`orders`) `d` on((`d`.`did` = `u`.`id`)))",
    "mail",
    "st",
    "y"
  );

  expect(
    await read(catalogOf({ ...TABLES, traced }), "SELECT * FROM traced", "mail", "st", "y")
  ).toEqual({ hidden: [false, false, false], note: undefined });
});

test("a function that reads a closed or unlisted table hides what it returns (V-521)", async () => {
  for (const body of [
    "RETURN (SELECT p FROM leaky LIMIT 1)",
    "RETURN (SELECT x.p FROM orders o, app.leaky x LIMIT 1)",
    "RETURN (WITH c AS (SELECT p FROM leaky) SELECT p FROM c)",
    "RETURN (TABLE leaky LIMIT 1)",
  ])
    for (const behind of [{ leaky: view("", "p") }, undefined]) {
      const tx = catalogOf({ ...TABLES, ...behind }, { f: body });
      const { hidden, note } = await read(tx, "SELECT f() AS note", "note");
      expect(hidden, body).toEqual([true]);
      expect(note, body).toContain("SHOW VIEW on app.leaky");
    }

  const tx = catalogOf(TABLES, {
    f: "RETURN (WITH c(s) AS (SELECT status FROM orders) SELECT max(s) FROM c USE INDEX (x), dual)",
  });

  expect(await read(tx, "SELECT f() AS note", "note")).toEqual({
    hidden: [false],
    note: undefined,
  });
});

const PARTIAL = { ...TABLES, vault: { columns: ["id"], byColumn: true } };

test("a function that reads a table listed only in part hides what it returns (V-527)", async () => {
  for (const [body, sqlMode] of [
    ["RETURN (SELECT value FROM vault LIMIT 1)", ""],
    ["RETURN (SELECT x.value FROM orders o JOIN app.vault AS x ON x.id = o.id LIMIT 1)", ""],
    ["RETURN (SELECT s FROM (SELECT * FROM vault) d(i, s))", ""],
    ["BEGIN DECLARE value int; SELECT vault.value INTO value FROM vault; RETURN value; END", ""],
    // The column is known by name, from another table.
    ["RETURN (SELECT concat(status, (SELECT status FROM vault)) FROM orders)", ""],
    // A CTE of the same name stands for the table only where it is in scope.
    ["RETURN (WITH vault AS (SELECT value FROM vault) SELECT value FROM vault)", ""],
    [
      "RETURN concat((WITH vault AS (SELECT 1 AS n) SELECT n FROM vault), (SELECT value FROM vault))",
      "",
    ],
    [
      "BEGIN DECLARE n int; WITH vault AS (SELECT 1 AS n) SELECT n INTO n FROM vault; RETURN (SELECT value FROM vault); END",
      "",
    ],
    ['RETURN (SELECT "value" FROM "vault" LIMIT 1)', "ANSI_QUOTES"],
  ] as const) {
    const tx = catalogOf(PARTIAL, { f: body }, sqlMode);
    const { hidden, note } = await read(tx, "SELECT f() AS note", "note");
    expect(hidden, body).toEqual([true]);
    expect(note, body).toContain("grant this user SELECT on app.vault,");
  }
});

test("a function behind another, or behind a view, is followed to the table (V-527)", async () => {
  const tx = catalogOf(
    {
      ...PARTIAL,
      v: view("select `app`.`g`() AS `note`", "note"),
      w: view("select `app`.`vault`.`value` AS `x` from `app`.`vault`", "x"),
    },
    {
      f: "RETURN (SELECT value FROM vault LIMIT 1)",
      g: "RETURN f()",
      by_view: "RETURN (SELECT x FROM w LIMIT 1)",
    }
  );

  for (const sql of ["SELECT note FROM v", "SELECT g() AS note", "SELECT by_view() AS note"]) {
    const { hidden, note } = await read(tx, sql, "note");
    expect(hidden, sql).toEqual([true]);
    expect(note, sql).toContain("SELECT on app.vault");
  }
});

test("a function over tables listed in full shows its result (V-527)", async () => {
  for (const body of [
    "RETURN (SELECT max(o.status) FROM orders AS o WHERE o.id = wanted)",
    "RETURN (SELECT count(*) FROM orders)",
    "RETURN (SELECT s FROM (SELECT * FROM orders) d(i, s) LIMIT 1)",
    "RETURN (WITH c(a, b) AS (SELECT id, status FROM orders), d AS (SELECT b FROM c) SELECT max(b) FROM d)",
    "RETURN (WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 3) SELECT max(i) FROM n)",
    "BEGIN DECLARE n decimal(10, 2); DECLARE t datetime(6); IF (n IN (1, 2)) THEN SET n = (n + 1); END IF; RETURN concat(cast(t AS char(20)), json_unquote(json_extract('{}', '$.a')), f(n)); END",
    "RETURN (SELECT max(r) FROM (SELECT row_number() OVER (PARTITION BY id) AS r FROM orders WHERE exists (SELECT 1 FROM orders u USE INDEX (k) WHERE u.id = orders.id)) x)",
    "BEGIN DECLARE a, b int DEFAULT 0; SELECT id INTO a FROM orders LIMIT 1; SET b = (a + 1); RETURN if(b > 1, left('xy', b), current_date); END",
    "BEGIN DECLARE done, a, b int; DECLARE c CURSOR FOR SELECT id, status FROM orders; DECLARE CONTINUE HANDLER FOR NOT FOUND SET done = 1; OPEN c; l: LOOP FETCH c INTO a, b; IF done THEN LEAVE l; END IF; END LOOP; CLOSE c; RETURN b; END",
  ])
    expect(
      await read(catalogOf(PARTIAL, { f: body }), "SELECT f(1) AS note", "note"),
      body
    ).toEqual({ hidden: [false], note: undefined });
});

test("a view's alias used for two tables doesn't pass one's column off as the other's (V-527)", async () => {
  const both = (first: string, second: string) =>
    view(
      `select (select \`a\`.\`status\` from \`app\`.\`${first}\` \`a\` limit 1) AS \`x\`,` +
        `(select \`a\`.\`id\` from \`app\`.\`${second}\` \`a\` limit 1) AS \`y\``,
      "x",
      "y"
    );

  const tx = catalogOf({
    ...PARTIAL,
    settings: { columns: ["id"], byColumn: true },
    logs: table("id", "email"),
    leaky: both("orders", "settings"),
    fine: both("orders", "logs"),
  });

  const { hidden, note } = await read(tx, "SELECT x FROM leaky", "x");
  expect(hidden).toEqual([true]);
  expect(note).toContain("SELECT on app.settings");
  expect(await read(tx, "SELECT x, y FROM fine", "x", "y")).toEqual({
    hidden: [false, false],
    note: undefined,
  });
});

test("a body's call to a stored function that isn't listed hides what it returns (V-527)", async () => {
  for (const call of ["app.g()", "g()", "`g`(1)", "upper(g ())", "other.f()", "`now`()"])
    for (const body of [`RETURN ${call}`, `RETURN (SELECT ${call} AS x)`]) {
      const tx = catalogOf(TABLES, { f: body });
      expect((await read(tx, "SELECT f() AS note", "note")).hidden, body).toEqual([true]);
    }
});

test("a MySQL read whose catalog can't be read hides every column", () => {
  const unlisted = { relations: [], unlisted: true };
  expect(hiddenColumns("SELECT p FROM leaky", [{ name: "p" }], MYSQL, unlisted)).toEqual([true]);
});

test("the note names three views and counts the rest", () => {
  const closed = ["a", "b", "c", "d", "e", "a"].map((name) => ({
    name,
    grant: "SHOW VIEW" as const,
  }));

  expect(closedNote(closed)).toEndWith(
    "Ask a database admin to grant this user SHOW VIEW on a, SHOW VIEW on b, SHOW VIEW on c and the same on 2 more, so Polaris can check it and show what is safe."
  );
});

test.each([
  ["a view", "SELECT n FROM facts", true],
  ["a function", "SELECT direct()", true],
  ["a function that calls one", "SELECT outer_one()", true],
  ["a function over a view", "SELECT by_view()", true],
  ["an ODBC join in a function", "SELECT joined()", true],
  ["an ordinary view", "SELECT id FROM paid", false],
  // A name that only a later MySQL has built in is a stored function's here.
  ["a function named as MySQL 9's own", "SELECT by_distance()", true],
  ["a function that calls an unlisted procedure named as a function", "SELECT by_call()", true],
  ["a column named as FETCH", "SELECT fetched()", true],
  ["an alias named as NEXT", "SELECT next_one()", true],
  ["a cursor", "SELECT cursors()", false],
  ["an ordinary function", "SELECT total(1), count(*) FROM orders", false],
])("%s that reaches a system schema is told before the read (V-560)", async (_, sql, reaches) => {
  const tx = catalogOf(
    {
      orders: { columns: ["id"] },
      paid: { columns: ["id"], view: "select `app`.`orders`.`id` AS `id` from `app`.`orders`" },
      facts: { columns: ["n"], view: "select 1 AS `n` from `information_schema`.`TABLES`" },
    },
    {
      direct: "RETURN (SELECT count(*) FROM performance_schema.threads)",
      outer_one: "RETURN direct()",
      by_view: "RETURN (SELECT count(*) FROM facts)",
      distance: "RETURN (SELECT count(*) FROM performance_schema.threads)",
      by_distance: "RETURN distance(1)",
      by_call: "BEGIN DECLARE n int; CALL total(n); RETURN total(n); END",
      fetched: "RETURN (SELECT o.fetch FROM hidden o)",
      next_one: "RETURN (SELECT o.fetch next FROM hidden o)",
      cursors:
        "BEGIN DECLARE n int; DECLARE c CURSOR FOR SELECT id FROM orders; OPEN c; FETCH NEXT FROM c INTO n; FETCH FROM c INTO n; CLOSE c; RETURN n; END",
      joined: "RETURN (SELECT count(*) FROM {oj hidden h LEFT JOIN orders o ON o.id = h.id})",
      total: "BEGIN DECLARE sys int DEFAULT 1; RETURN sys + (SELECT count(*) FROM orders); END",
    }
  );

  expect((await mysqlRelations(tx, sql, MYSQL)).catalogView).toBe(reaches);
});
