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
}

const table = (...columns: ReadonlyArray<string>): Listed => ({ columns });

const view = (definition: string | null, ...columns: ReadonlyArray<string>): Listed => ({
  columns,
  view: definition,
});

/** Answers the two catalog reads `mysqlRelations` makes from what the user may see. */
const catalogOf = (
  listed: Readonly<Record<string, Listed>>,
  functions: Readonly<Record<string, string>> = {}
): CatalogReader => {
  const unsafe = async (sql: string, params: ReadonlyArray<string>) =>
    sql.includes("ROUTINES")
      ? Object.entries(functions)
          .filter(([name]) => params.includes(name))
          .map(([name, definition]) => ({ schema_name: "app", name, definition }))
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
    "Ask a database admin to grant this user SHOW VIEW on a, SHOW VIEW on b, SHOW VIEW on c and the same on 2 more, so Polaris can check the view and show what is safe."
  );
});
