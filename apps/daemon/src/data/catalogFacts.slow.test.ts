import { expect, test } from "bun:test";
import { SQL } from "bun";
import { Database } from "bun:sqlite";
import { DataError } from "@polaris/protocol";
import { Redacted } from "effect";
import { executeRead } from "./execution.ts";
import { DataPools } from "./pools.ts";
import { disposable } from "./schemaCatalog.real.testing.ts";
import { runRead } from "./sqlite/jobs.ts";

const pg = process.env.POLARIS_TEST_PG_URL;

const mysql = process.env.POLARIS_TEST_MYSQL_URL;

const POSTGRES_FACTS = [
  ["SELECT nspname FROM pg_namespace WHERE nspname = 'public'", "public"],
  [
    "SELECT relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE c.relname = 'cf_items'",
    "cf_items",
  ],
  [
    "SELECT attname, format_type(atttypid, atttypmod) FROM pg_catalog.pg_attribute WHERE attrelid = 'cf_items'::regclass AND attname = 'id'",
    "id",
  ],
  [
    "SELECT indexrelid::regclass::text FROM pg_catalog.pg_index WHERE indrelid = 'cf_items'::regclass",
    "cf_items_pkey",
  ],
  [
    "SELECT conname FROM pg_catalog.pg_constraint WHERE conrelid = 'cf_child'::regclass AND contype = 'f'",
    "cf_child_parent",
  ],
  ["SELECT viewname FROM pg_catalog.pg_views WHERE viewname = 'cf_view'", "cf_view"],
  ["SELECT relname, n_live_tup FROM pg_stat_user_tables WHERE relname = 'cf_items'", "cf_items"],
  ["SELECT table_name FROM information_schema.tables WHERE table_name = 'cf_items'", "cf_items"],
  [
    "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'cf_items' AND column_name = 'id'",
    "id",
  ],
  [
    "SELECT column_name FROM information_schema.key_column_usage WHERE table_name = 'cf_items'",
    "id",
  ],
] as const;

const MYSQL_FACTS = [
  [
    "SELECT SCHEMA_NAME FROM information_schema.schemata WHERE SCHEMA_NAME = DATABASE()",
    "database",
  ],
  [
    "SELECT TABLE_NAME FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_items'",
    "cf_items",
  ],
  [
    "SELECT COLUMN_NAME, DATA_TYPE FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_items' AND COLUMN_NAME = 'id'",
    "id",
  ],
  [
    "SELECT COLUMN_NAME FROM information_schema.key_column_usage WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_child'",
    "parent",
  ],
  [
    "SELECT INDEX_NAME FROM information_schema.statistics WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_items'",
    "PRIMARY",
  ],
  [
    "SELECT TABLE_NAME FROM information_schema.views WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_view'",
    "cf_view",
  ],
  ["SHOW TABLES", "cf_child"],
  ["SHOW COLUMNS FROM cf_items", "id"],
  ["DESCRIBE cf_items", "id"],
] as const;

const POSTGRES_CALLS = [
  ["version", "SELECT version() LIKE 'PostgreSQL %'", [[true]]],
  ["extract", "SELECT extract(YEAR FROM DATE '2024-01-15')::int", [[2024]]],
  [
    "timezone",
    "SELECT timezone('UTC', TIMESTAMPTZ '2024-01-15 12:34:56+00')::text",
    [["2024-01-15 12:34:56"]],
  ],
  ["array_to_string", "SELECT array_to_string(ARRAY['a', 'b'], ',')", [["a,b"]]],
  [
    "string_to_table",
    "SELECT part FROM string_to_table('a,b', ',') AS part ORDER BY part",
    [["a"], ["b"]],
  ],
  ["pg_typeof", "SELECT pg_typeof(1)::text", [["integer"]]],
  ["to_regclass", "SELECT to_regclass('pg_catalog.pg_class') IS NOT NULL", [[true]]],
  ["jsonb_path_query", `SELECT jsonb_path_query('{"ordinal":7}', '$.ordinal')::text`, [["7"]]],
  [
    "jsonb_path_exists_tz",
    `SELECT jsonb_path_exists_tz('{"ordinal":7}', '$.ordinal ? (@ == 7)')`,
    [[true]],
  ],
  [
    "ts_headline",
    "SELECT ts_headline('simple', 'draft entry', plainto_tsquery('simple', 'draft'))",
    [["<b>draft</b> entry"]],
  ],
  ["has_table_privilege", "SELECT has_table_privilege('pg_catalog.pg_class', 'SELECT')", [[true]]],
  [
    "inet_client_addr",
    "SELECT inet_client_addr() IS NULL OR family(inet_client_addr()) IN (4, 6)",
    [[true]],
  ],
] as const;

const OMITTED = {
  postgres: ["SELECT i.indexdef FROM pg_catalog.pg_indexes i LIMIT 0", /\bindexdef\b/i],
  mysql: [
    "SELECT c.COLUMN_COMMENT FROM information_schema.columns c LIMIT 0",
    /\bcolumn_comment\b/i,
  ],
} as const;

// Metadata only: no sample or activity rows are requested.
const CONTAINED = {
  postgres: [
    ["V-550", "SELECT * FROM pg_catalog.pg_stats LIMIT 0"],
    ["V-550", "SELECT * FROM pg_catalog.pg_stats_ext LIMIT 0"],
    ["V-551", "SELECT * FROM pg_catalog.pg_stat_get_activity(NULL) LIMIT 0"],
    ["V-552", "SELECT * FROM pg_catalog.pg_attrdef LIMIT 0"],
  ],
  mysql: [
    ["V-550", "SELECT * FROM information_schema.COLUMN_STATISTICS LIMIT 0"],
    ["V-551", "SELECT * FROM performance_schema.events_statements_current LIMIT 0"],
  ],
} as const;

type CatalogWork = Parameters<typeof disposable>[2];

async function reader(
  engine: "postgres" | "mysql",
  url: string,
  work: (
    db: Parameters<CatalogWork>[0],
    database: string,
    read: (sql: string, redact?: boolean) => ReturnType<typeof executeRead>
  ) => Promise<void>
) {
  await disposable(engine, url, async (db, { source, connection }) => {
    const pools = new DataPools();

    const read = (sql: string, redact = true) =>
      executeRead(
        pools,
        {
          source,
          connection,
          sql,
          limit: 10,
          redact,
        },
        AbortSignal.timeout(30_000)
      );

    try {
      await work(db, connection.database, read);
    } finally {
      await pools.close();
    }
  });
}

async function readError(result: ReturnType<typeof executeRead>): Promise<DataError> {
  try {
    await result;
  } catch (error) {
    if (error instanceof DataError) return error;
    throw error;
  }

  throw new Error("Expected the catalog query to be refused.");
}

for (const engine of ["postgres", "mysql"] as const) {
  const url = engine === "postgres" ? pg : mysql;

  test.skipIf(!url)(`${engine}: projected schema facts stay visible`, async () => {
    await reader(engine, url!, async (db, database, read) => {
      await db`CREATE TABLE cf_items (id int PRIMARY KEY, note varchar(80) DEFAULT 'draft')`;
      await db`CREATE TABLE cf_child (parent int, CONSTRAINT cf_child_parent FOREIGN KEY (parent) REFERENCES cf_items(id))`;
      await db`CREATE VIEW cf_view AS SELECT id FROM cf_items`;

      for (const [sql, expected] of engine === "postgres" ? POSTGRES_FACTS : MYSQL_FACTS) {
        const result = await read(sql);

        expect(result.rows[0]?.[0], sql).toBe(expected === "database" ? database : expected);
        expect(result.hidden, sql).not.toContain(true);
      }
    });
  });

  for (const [id, sql] of CONTAINED[engine]) {
    test.skipIf(!url)(`${engine}: ${sql} is refused (${id})`, async () => {
      await reader(engine, url!, async (_, _database, read) => {
        const error = await readError(read(sql));

        expect(error.code).toBe("E-DATA-READ-ONLY");
      });
    });
  }

  test.skipIf(!url)(`${engine}: a refused catalog projection names the omitted field`, async () => {
    await reader(engine, url!, async (_, _database, read) => {
      const [sql, field] = OMITTED[engine];

      const error = await readError(read(sql));

      expect(error.code).toBe("E-DATA-READ-ONLY");
      expect(error.message).toMatch(field);
    });
  });

  test.skipIf(!url)(
    `${engine}: catalog default filters see only display values (V-552)`,
    async () => {
      await reader(engine, url!, async (db, _database, read) => {
        await db`CREATE TABLE cf_defaults (absent int, off_value int DEFAULT 0, on_value int DEFAULT 1, status varchar(20) DEFAULT 'draft')`;
        const schema = engine === "postgres" ? "current_schema()" : "DATABASE()";
        const source = `FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = 'cf_defaults'`;

        expect(
          (await read(`SELECT column_name, column_default ${source} ORDER BY ordinal_position`))
            .rows
        ).toEqual([
          ["absent", null],
          ["off_value", "0"],
          ["on_value", "1"],
          ["status", "[redacted]"],
        ]);
        expect(
          (await read(`SELECT column_name ${source} AND column_default = '[redacted]'`)).rows
        ).toEqual([["status"]]);
        expect(
          (await read(`SELECT column_name ${source} AND column_default LIKE '%draft%'`)).rows
        ).toEqual([]);
      });
    }
  );

  const scopeQueries = {
    CTE: (body: string) => `WITH visible AS (${body}) SELECT table_name FROM visible`,
    "derived table": (body: string) => `SELECT table_name FROM (${body}) AS visible`,
  };

  for (const [queryKind, query] of Object.entries(scopeQueries)) {
    test.skipIf(!url)(`${engine}: a ${queryKind} can read projected catalog facts`, async () => {
      await reader(engine, url!, async (db, _database, read) => {
        await db`CREATE TABLE cf_scope (id int)`;
        const schema = engine === "postgres" ? "current_schema()" : "DATABASE()";
        const body = `SELECT table_name FROM information_schema.tables WHERE table_schema = ${schema} AND table_name = 'cf_scope'`;

        expect((await read(query(body))).rows).toEqual([["cf_scope"]]);
      });
    });
  }

  test.skipIf(!url)(`${engine}: a CTE can shadow a catalog name`, async () => {
    await reader(engine, url!, async (_, _database, read) => {
      const shadow = engine === "postgres" ? "pg_class" : "information_schema";

      const result = await read(
        `WITH ${shadow} AS (SELECT 'local' AS label) SELECT label FROM ${shadow}`
      );

      expect(result.rows).toEqual([["local"]]);
    });
  });

  for (const predicate of ["'cf_scope' IN", "EXISTS"] as const) {
    test.skipIf(!url)(
      `${engine}: catalog subqueries in ${predicate} predicates remain refused`,
      async () => {
        await reader(engine, url!, async (_, _database, read) => {
          const error = await readError(
            read(
              `SELECT 'local' WHERE ${predicate} (SELECT table_name FROM information_schema.tables LIMIT 0)`
            )
          );

          expect(error.code).toBe("E-DATA-READ-ONLY");
        });
      }
    );
  }
}

for (const [name, sql, expected] of POSTGRES_CALLS) {
  test.skipIf(!pg)(`PostgreSQL agents can use ${name}`, async () => {
    await reader("postgres", pg!, async (_, _database, read) => {
      expect((await read(sql)).rows).toEqual(expected.map((row) => [...row]));
    });
  });
}

test.skipIf(!pg)("PostgreSQL agents can use json_populate_record", async () => {
  await reader("postgres", pg!, async (db, _database, read) => {
    await db`CREATE TYPE cf_pair AS (ordinal int)`;

    expect(
      (await read(`SELECT ordinal FROM json_populate_record(NULL::cf_pair, '{"ordinal":7}')`)).rows
    ).toEqual([[7]]);
  });
});

test.skipIf(!pg)("PostgreSQL exposes extension, database and enum metadata", async () => {
  await reader("postgres", pg!, async (db, database, read) => {
    await db`CREATE TYPE cf_status AS ENUM ('draft', 'published')`;

    const extensions = await read(`SELECT extname, extversion, nspname FROM pg_catalog.pg_extension
      JOIN pg_catalog.pg_namespace n ON n.oid = extnamespace WHERE extname = 'plpgsql'`);

    const databases = await read(
      "SELECT oid::text, datname FROM pg_catalog.pg_database WHERE datname = current_database()"
    );

    const labels = await read(
      "SELECT enumlabel FROM pg_catalog.pg_enum WHERE enumtypid = 'cf_status'::regtype ORDER BY enumsortorder"
    );

    const [extensionName, extensionVersion, namespace] = extensions.rows[0] ?? [];
    const [databaseOid, databaseName] = databases.rows[0] ?? [];

    expect(extensions.rows).toHaveLength(1);
    expect([extensionName, namespace]).toEqual(["plpgsql", "pg_catalog"]);
    expect(extensionVersion).toMatch(/^\d+\.\d+$/);
    expect(databases.rows).toHaveLength(1);
    expect(databaseOid).toMatch(/^[1-9]\d*$/);
    expect(databaseName).toBe(database);
    expect(labels.rows).toEqual([["draft"], ["published"]]);
  });
});

test.skipIf(!pg)(
  "PostgreSQL refuses a routine that reaches a nonprojected catalog (V-552)",
  async () => {
    await reader("postgres", pg!, async (db, _database, read) => {
      await db`CREATE FUNCTION cf_default_count() RETURNS bigint LANGUAGE SQL STABLE
      BEGIN ATOMIC SELECT count(*) FROM pg_catalog.pg_attrdef WHERE false; END`;

      const error = await readError(read("SELECT cf_default_count()"));

      expect(error.code).toBe("E-DATA-READ-ONLY");
    });
  }
);

/** Text a person wrote, in a column the projection omits from a catalog it does list. */
const OMITTED_TEXT = {
  bound: "SELECT pg_get_expr(relpartbound, oid) FROM pg_class WHERE relname = 'cf_part'",
  check: "SELECT pg_get_expr(conbin, conrelid) FROM pg_constraint WHERE conname = 'cf_check'",
  predicate: "SELECT pg_get_expr(indpred, indrelid) FROM pg_index WHERE indpred IS NOT NULL",
  default: "SELECT typdefault FROM pg_type WHERE typname = 'cf_text'",
  locks: "SELECT string_agg(l::text, ',') FROM pg_locks l",
  depends: "SELECT count(*)::text FROM pg_depend",
} as const;

const viaRoutine = async (db: Parameters<CatalogWork>[0], name: string, body: string) => {
  await db.unsafe(
    `CREATE FUNCTION cf_sql_${name}() RETURNS text LANGUAGE sql STABLE AS $$ ${body} $$`
  );
  await db.unsafe(`CREATE FUNCTION cf_pl_${name}() RETURNS text LANGUAGE plpgsql STABLE
    AS $$ BEGIN RETURN (${body}); END $$`);
  await db.unsafe(`CREATE FUNCTION cf_dyn_${name}() RETURNS text LANGUAGE plpgsql STABLE
    AS $f$ DECLARE r text; BEGIN EXECUTE $$ ${body} $$ INTO r; RETURN r; END $f$`);
  await db.unsafe(`CREATE VIEW cf_view_${name} AS SELECT cf_pl_${name}() AS found`);
};

test.skipIf(!pg)(
  "PostgreSQL refuses a routine that reads a listed catalog, or one Polaris read first (V-567)",
  async () => {
    await reader("postgres", pg!, async (db, _database, read) => {
      await db`CREATE TABLE cf_parent (label text) PARTITION BY LIST (label)`;
      await db`CREATE TABLE cf_part PARTITION OF cf_parent FOR VALUES IN ('zqmark')`;
      await db`CREATE TABLE cf_notes (label text CONSTRAINT cf_check CHECK (label <> 'zqmark'))`;
      await db`CREATE INDEX ON cf_notes (label) WHERE label <> 'zqmark'`;
      await db`CREATE DOMAIN cf_text AS text DEFAULT 'zqmark'`;

      for (const [name, body] of Object.entries(OMITTED_TEXT)) {
        await viaRoutine(db, name, body);

        for (const sql of [
          `SELECT cf_sql_${name}()`,
          `SELECT cf_pl_${name}()`,
          `SELECT cf_dyn_${name}()`,
          `SELECT found FROM cf_view_${name}`,
        ])
          expect((await readError(read(sql))).code, sql).toBe("E-DATA-READ-ONLY");
      }
    });
  },
  60_000
);

test.skipIf(!pg)(
  "PostgreSQL refuses a routine beside the projected catalog it could read whole (V-567)",
  async () => {
    await reader("postgres", pg!, async (db, _database, read) => {
      await db`CREATE TABLE cf_items (id int, label text DEFAULT 'zqmark')`;
      await db`CREATE FUNCTION cf_default(int, int) RETURNS text LANGUAGE sql STABLE
        AS 'SELECT string_agg(column_default, '','') FROM information_schema.columns'`;
      await db`CREATE OPERATOR === (LEFTARG = int, RIGHTARG = int, FUNCTION = cf_default)`;
      await db`CREATE FUNCTION cf_known(int) RETURNS boolean LANGUAGE sql STABLE
        AS 'SELECT count(*) > 0 FROM pg_catalog.pg_class'`;
      await db`CREATE DOMAIN cf_id AS int CHECK (cf_known(VALUE))`;
      await db`CREATE VIEW cf_shown AS SELECT cf_default(1, 2) AS found`;
      await db`CREATE FUNCTION cf_step(text, int) RETURNS text LANGUAGE plpgsql STABLE
        AS 'BEGIN RETURN cf_default(1, 2); END'`;
      // PostgreSQL lists every aggregate's language as internal, whatever its steps are written in.
      await db`CREATE AGGREGATE cf_gather(int) (SFUNC = cf_step, STYPE = text)`;

      for (const sql of [
        "SELECT 1 === 2 FROM information_schema.columns LIMIT 1",
        "SELECT cf_default(1, 2) FROM information_schema.columns LIMIT 1",
        "SELECT cf_gather(ordinal_position) FROM information_schema.columns",
        "SELECT 1::cf_id FROM pg_catalog.pg_class LIMIT 1",
        "SELECT v.found FROM cf_shown v, information_schema.columns c LIMIT 1",
      ]) {
        const error = await readError(read(sql));
        expect(error.message, sql).toContain("can't tell which catalog columns");
        expect(error.fix, sql).toContain("Read the catalog in one statement");
      }

      const facts =
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'cf_items'";

      expect((await read(`${facts} ORDER BY 1`)).rows).toEqual([["id"], ["label"]]);
    });
  }
);

test.skipIf(!pg)("PostgreSQL still runs routines that read only tables (V-567)", async () => {
  await reader("postgres", pg!, async (db, _database, read) => {
    await db`CREATE EXTENSION pg_trgm`;
    await db`CREATE TABLE cf_items (id int, label text)`;
    await db`INSERT INTO cf_items VALUES (7, 'draft')`;
    await db`CREATE FUNCTION cf_label() RETURNS text LANGUAGE plpgsql STABLE
      AS 'BEGIN RETURN (SELECT label FROM cf_items); END'`;
    await db`CREATE VIEW cf_shown AS SELECT id, label FROM cf_items`;

    expect((await read("SELECT cf_label()")).rows).toEqual([["draft"]]);
    expect((await read("SELECT id, label FROM cf_shown")).rows).toEqual([[7, "draft"]]);
    // An extension's C code is trusted, so it may sit beside a catalog.
    const named = "SELECT similarity(relname, 'cf_items') FROM pg_class WHERE relname = 'cf_items'";
    expect((await read(named)).rows).toEqual([[1]]);
  });
});

test.skipIf(!pg)(
  "PostgreSQL refuses an extension-owned view even with a constant body",
  async () => {
    await reader("postgres", pg!, async (db, _database, read) => {
      await db`CREATE VIEW cf_extension_view AS SELECT 7 AS ordinal`;
      await db`ALTER EXTENSION plpgsql ADD VIEW cf_extension_view`;
      await db`CREATE TABLE cf_extension_items (ordinal int)`;
      await db`ALTER EXTENSION plpgsql ADD TABLE cf_extension_items`;
      await db`INSERT INTO cf_extension_items VALUES (7)`;

      const error = await readError(read("SELECT ordinal FROM cf_extension_view"));

      expect(error.code).toBe("E-DATA-READ-ONLY");
      expect((await read("SELECT ordinal FROM cf_extension_items")).rows).toEqual([[7]]);
    });
  }
);

/** Each names a catalog the policy omits where a relation stands, beside an alias spelled like it. */
const MYSQL_ALIASED = [
  "SELECT mysql.TABLE_NAME FROM information_schema.tables AS mysql WHERE EXISTS (TABLE mysql.user)",
  "SELECT sys.TABLE_NAME FROM information_schema.tables AS sys WHERE EXISTS (TABLE sys.processlist)",
  "SELECT 1 FROM information_schema.tables AS performance_schema WHERE EXISTS (TABLE performance_schema.threads)",
  "SELECT 1 FROM information_schema.tables AS `MySQL` WHERE ('a', 'b', 'c') IN (TABLE mysql.component)",
  "SELECT 1 FROM information_schema.tables AS mysql WHERE EXISTS (SELECT 1 FROM cf_items USE INDEX FOR ORDER BY (PRIMARY), mysql.user)",
  "WITH c AS (SELECT 1 AS id) SELECT id FROM c AS mysql",
] as const;

test.skipIf(!mysql)("MySQL refuses an alias that names a system schema (ENG-1643)", async () => {
  await reader("mysql", mysql!, async (db, _database, read) => {
    await db`CREATE TABLE cf_items (id int PRIMARY KEY)`;
    await db`INSERT INTO cf_items VALUES (7)`;

    for (const sql of MYSQL_ALIASED) {
      const error = await readError(read(`${sql} LIMIT 1`));

      expect(error.code, sql).toBe("E-DATA-READ-ONLY");
      expect(error.message, sql).toMatch(
        /^The alias \w+ is also the name of a database catalog\.$/
      );
    }

    const facts = "SELECT t.TABLE_NAME FROM information_schema.tables AS t";
    const named = "t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME = 'cf_items'";

    expect((await read(`${facts} WHERE ${named} AND EXISTS (TABLE cf_items)`)).rows).toEqual([
      ["cf_items"],
    ]);
    expect((await read("SELECT t.id FROM cf_items AS t")).rows).toEqual([[7]]);
    expect((await read("TABLE cf_items")).rows).toEqual([[7]]);
  });
});

// A server with lower_case_table_names=1 takes this dotted capital for an `i`; others know no such name.
test.skipIf(!mysql)(
  "MySQL refuses a catalog spelled as the server folds it (ENG-1643)",
  async () => {
    await reader("mysql", mysql!, async (_, _database, read) => {
      for (const table of ["columns", "processlist"]) {
        const error = await readError(
          read(`SELECT COUNT(*) FROM \`\u0130nformation_schema\`.${table}`)
        );

        expect(error.code, table).toBe("E-DATA-READ-ONLY");
      }
    });
  }
);

test.skipIf(!pg)("PostgreSQL keeps a catalog's name for its own columns (ENG-1643)", async () => {
  await reader("postgres", pg!, async (db, _database, read) => {
    await db`CREATE TABLE cf_items (id int PRIMARY KEY)`;

    const refusals = [
      "SELECT pg_authid.relname FROM pg_class AS pg_authid",
      'SELECT "PG_AUTHID".relname FROM pg_class AS "PG_AUTHID" WHERE EXISTS (TABLE pg_authid)',
      "SELECT columns.column_name FROM information_schema.columns WHERE EXISTS (TABLE columns.stats)",
    ];

    for (const sql of refusals)
      expect((await readError(read(sql))).code, sql).toBe("E-DATA-READ-ONLY");

    expect(
      (
        await read(`SELECT pg_class.relname, columns.column_name FROM pg_class
          JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
          JOIN information_schema.columns ON columns.table_name = pg_class.relname
          WHERE pg_class.relname = 'cf_items' ORDER BY pg_namespace.nspname, columns.column_name`)
      ).rows
    ).toEqual([["cf_items", "id"]]);
  });
});

test.skipIf(!pg)(
  "PostgreSQL refuses a read that could reach a catalog when pg_locks can't be read (ENG-1643)",
  async () => {
    const user = `cf_reader_${crypto.randomUUID().slice(0, 8)}`;
    const long = `cf_${"v".repeat(60)}`;
    const admin = new SQL(pg!);

    try {
      await admin.unsafe(`CREATE ROLE ${user} LOGIN PASSWORD 'cf-pass'`);
      await disposable("postgres", pg!, async (db, { source, connection }) => {
        const pools = new DataPools();
        const login = { ...connection, username: user, password: Redacted.make("cf-pass") };

        const read = (sql: string) =>
          executeRead(
            pools,
            { source, connection: login, sql, limit: 10, redact: true },
            AbortSignal.timeout(30_000)
          );

        const unchecked = async (sql: string) => {
          const error = await readError(read(sql));
          expect(error.code, sql).toBe("E-DATA-READ-ONLY");
          expect(error.message, sql).toContain("can't read pg_locks");
        };

        try {
          await db`CREATE TABLE cf_items (id int, label text)`;
          await db`INSERT INTO cf_items VALUES (7, 'draft')`;
          await db`CREATE TABLE cf_rows (id int)`;
          await db`ALTER TABLE cf_rows ENABLE ROW LEVEL SECURITY`;
          await db`CREATE VIEW cf_roles AS SELECT rolname FROM pg_catalog.pg_authid`;
          await db.unsafe(`CREATE VIEW ${long} AS SELECT rolname FROM pg_catalog.pg_authid`);
          await db`CREATE VIEW "cf_ÉTAT" AS SELECT rolname FROM pg_catalog.pg_authid`;
          await db`CREATE FUNCTION cf_count() RETURNS bigint LANGUAGE SQL STABLE SECURITY DEFINER
            AS 'SELECT count(*) FROM pg_catalog.pg_authid'`;
          await db.unsafe(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${user}`);

          const facts = "SELECT relname FROM pg_catalog.pg_class WHERE relname = 'cf_items'";
          expect((await read(facts)).rows).toEqual([["cf_items"]]);
          await db`REVOKE SELECT ON pg_catalog.pg_locks FROM PUBLIC`;

          await unchecked(facts);
          await unchecked("SELECT 1 FROM cf_roles WHERE rolname LIKE 'cf%'");
          await unchecked(`SELECT 1 FROM ${long}_past_the_limit`);
          await unchecked('SELECT 1 FROM "cf_ÉTAT"');
          await unchecked("SELECT id FROM cf_rows");

          const table = await read("SELECT id, label FROM cf_items WHERE lower(label) = 'draft'");
          expect(table.rows).toEqual([[7, "draft"]]);
          expect(table.hidden).toEqual([false, false]);

          await db`CREATE FUNCTION cf_same(int, int) RETURNS boolean LANGUAGE SQL STABLE
            AS 'SELECT count(*) > 0 FROM pg_catalog.pg_class'`;
          await db`CREATE OPERATOR === (LEFTARG = int, RIGHTARG = int, FUNCTION = cf_same)`;
          await unchecked("SELECT id FROM cf_items WHERE id === 7");
          await db`DROP OPERATOR === (int, int)`;

          await db`CREATE DOMAIN cf_known AS int CHECK (cf_same(VALUE, VALUE))`;
          await unchecked("SELECT id::cf_known FROM cf_items");
        } finally {
          await pools.close();
        }
      });
    } finally {
      await admin.unsafe(`DROP ROLE IF EXISTS ${user}`);
      await admin.close({ timeout: 0 });
    }
  },
  60_000
);

test.skipIf(!mysql)(
  "MySQL catalog displays enum and set labels only for ordinary columns",
  async () => {
    await reader("mysql", mysql!, async (db, _database, read) => {
      await db`CREATE TABLE cf_enum (status ENUM('draft', 'published'), tags SET('blue', 'green'), password ENUM('draft'))`;

      const facts = await read(`SELECT COLUMN_NAME, COLUMN_TYPE FROM information_schema.columns
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_enum' ORDER BY ORDINAL_POSITION`);

      const shown = await read("SHOW COLUMNS FROM cf_enum");

      for (const rows of [facts.rows, shown.rows]) {
        expect(rows.slice(0, 2).map((row) => row.slice(0, 2))).toEqual([
          ["status", "enum('draft','published')"],
          ["tags", "set('blue','green')"],
        ]);
        expect(rows[2]?.[0]).toBe("password");
        expect(rows[2]?.[1]).toMatch(/^(?:enum|\[redacted\])$/);
      }
    });
  }
);

test.skipIf(!mysql)("MySQL catalog displays safe EXTRA flags", async () => {
  await reader("mysql", mysql!, async (db, _database, read) => {
    await db`CREATE TABLE cf_extra (id int AUTO_INCREMENT PRIMARY KEY, subtotal int,
      total int GENERATED ALWAYS AS (subtotal + 1) STORED,
      changed_at TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6))`;

    const result = await read(`SELECT COLUMN_NAME, EXTRA FROM information_schema.columns
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cf_extra' ORDER BY ORDINAL_POSITION`);

    expect(result.rows).toEqual([
      ["id", "auto_increment"],
      ["subtotal", ""],
      ["total", "STORED GENERATED"],
      ["changed_at", "DEFAULT_GENERATED on update CURRENT_TIMESTAMP"],
    ]);
  });
});

test("SQLite supported pragmas scrub defaults before applying filters, not after (V-552)", () => {
  using db = new Database(":memory:");
  db.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, status TEXT DEFAULT 'draft', active INT DEFAULT 1);
    CREATE INDEX items_status ON items(status);
    CREATE TABLE child (parent INT REFERENCES items(id));`);

  const read = (sql: string, relations = true) =>
    runRead(db, {
      kind: "read",
      file: ":memory:",
      sql,
      params: [],
      limit: 10,
      relations,
    }).rows;

  expect(
    read("SELECT name, type, dflt_value FROM pragma_table_info('items') WHERE name = 'status'")
  ).toEqual([["status", "TEXT", "[redacted]"]]);
  expect(read("SELECT dflt_value FROM pragma_table_xinfo('items') WHERE name = 'active'")).toEqual([
    ["1"],
  ]);
  expect(read("SELECT name FROM pragma_index_list('items')")).toEqual([["items_status"]]);
  expect(read('SELECT "table", "from", "to" FROM pragma_foreign_key_list(\'child\')')).toEqual([
    ["items", "parent", "id"],
  ]);
  expect(read("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).toEqual([
    ["child"],
    ["items"],
  ]);
  expect(
    read(`SELECT s.name, p.name AS column_name FROM sqlite_master s
    JOIN pragma_table_info('items') p ON s.name = 'items' WHERE p.name = 'status'`)
  ).toEqual([["items", "status"]]);
  expect(JSON.stringify(read("EXPLAIN QUERY PLAN SELECT * FROM items"))).toContain("SCAN items");

  const catalogPlan = read(
    "EXPLAIN QUERY PLAN SELECT name FROM sqlite_master WHERE type = 'table'"
  );

  expect(catalogPlan.map((row) => row[3]).join("\n")).toMatch(/^SCAN (?:main\.)?sqlite_master\b/m);
  expect(
    read("SELECT dflt_value FROM pragma_table_info('items') WHERE name = 'status'", false)
  ).toEqual([["'draft'"]]);
});
