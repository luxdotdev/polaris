/** The catalog guard over generated aliases and places a relation can stand (ADR 0091, ENG-1643). */
import { expect } from "bun:test";
import { Database } from "bun:sqlite";
import { DataError } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { mysqlQuote, postgresQuote, projectCatalog } from "./catalogRead.ts";
import { mysqlSystemSchema } from "./mysqlCatalogFacts.ts";
import { isIdentifier } from "./readShape.ts";
import { runRead } from "./sqlite/jobs.ts";

const MYSQL = { engine: "mysql", sqlMode: "", foldTableNames: false } as const;

const POSTGRES = { engine: "postgres", standardConformingStrings: true } as const;

const mysql = (sql: string) =>
  projectCatalog(sql, MYSQL, {
    nested: true,
    quote: mysqlQuote,
    watches: (tokens, i) => isIdentifier(tokens[i]) && mysqlSystemSchema(tokens[i]!.lower),
    project: (source) =>
      "table" in source && source.schema !== undefined && mysqlSystemSchema(source.schema)
        ? "SELECT 'fact' AS name"
        : undefined,
  });

const postgres = (sql: string) =>
  projectCatalog(sql, POSTGRES, {
    nested: true,
    quote: postgresQuote,
    watches: (tokens, i) => isIdentifier(tokens[i]) && tokens[i]!.lower === "columns",
    project: (source) =>
      "table" in source && source.schema === "information_schema"
        ? "SELECT 'fact' AS name"
        : undefined,
  });

const refused = (run: () => string) => {
  try {
    return `ran: ${run()}`;
  } catch (error) {
    return error instanceof DataError ? error.code : `failed: ${String(error)}`;
  }
};

const cased = (name: string, upper: ReadonlyArray<boolean>) =>
  name.replace(/./g, (char, i: number) => (upper[i % upper.length] ? char.toUpperCase() : char));

const cases = gen.array(gen.bool(), { minLength: 1, maxLength: 6 });

const spelled = (names: ReadonlyArray<string>, quote: (name: string) => string) =>
  gen
    .tuple(gen.constantFrom(...names), cases, gen.bool())
    .map(([name, upper, quoted]) => (quoted ? quote(cased(name, upper)) : cased(name, upper)));

/** Every place in a predicate where a server reads a relation's name. */
const places = gen.constantFrom<(relation: string) => string>(
  (relation) => `EXISTS (TABLE ${relation})`,
  (relation) => `('a', 'b') IN (TABLE ${relation})`,
  (relation) => `EXISTS (SELECT 1 FROM ${relation})`,
  (relation) => `EXISTS (SELECT 1 FROM notes n, ${relation})`,
  (relation) => `EXISTS (SELECT 1 FROM notes n JOIN ${relation} ON true)`,
  (relation) => `EXISTS (SELECT 1 FROM notes n JOIN notes m ON n.id = m.id, ${relation})`,
  (relation) => `EXISTS (SELECT 1 FROM (notes n CROSS JOIN ${relation}))`,
  (relation) => `EXISTS (SELECT 1 FROM notes UNION TABLE ${relation})`,
  (relation) => `EXISTS (WITH c AS (TABLE ${relation}) SELECT 1 FROM c)`,
  (relation) => `EXISTS (SELECT 1 FROM (SELECT 1 FROM notes n, ${relation}) AS d)`
);

/** MySQL's index hint reads as an ORDER BY, so the comma after it doesn't look like a FROM list's. */
const mysqlPlaces = gen.oneOf(
  places,
  gen.constant(
    (relation: string) => `EXISTS (SELECT 1 FROM notes USE INDEX FOR ORDER BY (a), ${relation})`
  )
);

const sources = gen.constantFrom<(alias: string) => readonly [string, string]>(
  (alias) => ["", `information_schema.tables AS ${alias}`],
  (alias) => ["", `information_schema.tables ${alias}`],
  (alias) => ["", `(SELECT TABLE_NAME FROM information_schema.tables) AS ${alias}`],
  (alias) => ["", `information_schema.tables t JOIN notes AS ${alias} ON true`],
  (alias) => ["WITH c AS (SELECT 1 AS id)", `c AS ${alias}`],
  (alias) => [
    "WITH c AS (SELECT 1 AS id)",
    `information_schema.tables AS ${alias} JOIN c ON c.id = 1`,
  ]
);

const systems = [
  "mysql",
  "sys",
  "performance_schema",
  "information_schema",
  "\u0130nformation_schema",
];

propTest(
  "MySQL: no alias lets a system schema's relation through, wherever it stands",
  { seed: 0x5f1701n },
  property(
    gen.tuple(
      sources,
      gen.oneOf(spelled(systems, mysqlQuote), gen.constantFrom("t", "`own notes`")),
      mysqlPlaces,
      spelled(systems, mysqlQuote)
    ),
    ([source, alias, place, schema]) => {
      const [before, from] = source(alias);
      const sql = `${before} SELECT 1 FROM ${from} WHERE ${place(`${schema}.user`)}`;

      expect(refused(() => mysql(sql))).toBe("E-DATA-READ-ONLY");
    }
  )
);

propTest(
  "MySQL: an alias that names a system schema is refused, any other reads facts and app tables",
  { seed: 0x5f1702n },
  property(
    gen.tuple(
      sources,
      gen.oneOf(spelled(systems, mysqlQuote), gen.constantFrom("t1", "`own notes`", "mysql2")),
      places
    ),
    ([source, alias, place]) => {
      const [before, from] = source(alias);

      const outcome = refused(() =>
        mysql(`${before} SELECT 1 FROM ${from} WHERE ${place("app.notes")}`)
      );

      if (mysqlSystemSchema(alias.replaceAll("`", ""))) expect(outcome).toBe("E-DATA-READ-ONLY");
      else expect(outcome).toStartWith("ran: ");
    }
  )
);

const POSTGRES_SOURCE = "FROM information_schema.columns";

propTest(
  "PostgreSQL: a catalog's own name qualifies its columns, never another relation",
  { seed: 0x5f1703n },
  property(gen.tuple(places, spelled(["columns"], postgresQuote)), ([place, schema]) => {
    const read = (predicate: string) =>
      refused(() => postgres(`SELECT 1 ${POSTGRES_SOURCE} WHERE ${predicate}`));

    expect(read(place(`${schema}.stats`))).toBe("E-DATA-READ-ONLY");
    expect(read(place("app.stats"))).toStartWith("ran: ");
    expect(read(`lower(${schema}.name) = 'id' AND ${place("app.stats")}`)).toStartWith("ran: ");
  })
);

const sqliteString = (name: string) => `'${name}'`;

const sqliteName = gen.oneOf(
  spelled(["sqlite_master", "sqlite_schema"], postgresQuote),
  spelled(["sqlite_master", "sqlite_schema"], sqliteString)
);

const sqlitePlaces = gen.constantFrom<(relation: string) => string>(
  (relation) => `('table', 'notes', 'notes', 2, 'x') IN ${relation}`,
  (relation) => `('table', 'notes', 'notes', 2, 'x') NOT IN main.${relation}`,
  (relation) => `('table', 'notes', 'notes', 2, 'x') IN 'main' . ${relation}`,
  (relation) => `EXISTS (SELECT 1 FROM ${relation})`,
  (relation) => `EXISTS (SELECT 1 FROM notes n, main.${relation})`,
  (relation) => `EXISTS (SELECT 1 FROM notes n JOIN notes m ON n.id = m.id, ${relation})`
);

propTest(
  "SQLite: a schema table in a predicate is refused, spelled as a name or a string",
  { seed: 0x5f1704n },
  property(
    gen.tuple(
      gen.constantFrom("notes", "pragma_table_info('notes')", "pragma_table_info('notes') AS p"),
      sqlitePlaces,
      sqliteName
    ),
    ([source, place, name]) => {
      using db = new Database(":memory:");
      db.exec("CREATE TABLE notes (id INTEGER)");
      const sql = `SELECT 1 FROM ${source} WHERE ${place(name)}`;

      const read = () =>
        JSON.stringify(
          runRead(db, {
            kind: "read",
            file: ":memory:",
            sql,
            params: [],
            limit: 1,
            relations: true,
          }).rows
        );

      expect(refused(read)).toBe("E-DATA-READ-ONLY");
    }
  )
);
