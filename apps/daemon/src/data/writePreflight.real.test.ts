import { expect, test } from "bun:test";
import { SQL } from "bun";
import {
  ApprovalDecision,
  DataError,
  DataSource,
  Unsupported,
  type RequestId,
} from "@polaris/protocol";
import { Effect, Layer, Predicate, Redacted, Schema, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { decideSession } from "../engine/session.ts";
import { approvalLayer, seedDataSession, started } from "./approvals.testing.ts";
import { parseConnection, type DataConnection } from "./connection.ts";
import { DataQueries, DataSources } from "./index.ts";
import { QueryLog } from "./queryLog.ts";
import { sqlOptions } from "./pools.ts";
import { directSchemaTriggerGrant, writePreflight } from "./writePreflight.ts";
import { identifier } from "./writeSql.ts";

const url = process.env.POLARIS_TEST_MYSQL_URL;

const mode = { engine: "mysql", sqlMode: "" } as const;

const sourceFields = Schema.decodeUnknownSync(Schema.Struct(DataSource.fields));

const grantContext = { semantics: "pattern", casing: "sensitive", activeRoles: "NONE" } as const;

test.each([
  ["app_%", "app7", true],
  ["app_%", "app75", true],
  ["app_%", "app", false],
  ["app__%", "app7", false],
  ["app\\_%", "app_main", true],
  ["app\\_%", "appZmain", false],
  ["app\\_main\\%", "app_main%", true],
  ["app\\_main\\%", "app_main7", false],
  ["app\\_é", "app_é", true],
  ["app_", "appé", false],
] as const)("MySQL schema trigger proof for %s against %s", (schema, name, proved) => {
  expect(directSchemaTriggerGrant(name, [{ schema, trigger: true }], grantContext)).toBe(proved);
});

test("MySQL schema trigger proof requires each matching direct grant and no active role", () => {
  const patterns = [
    { schema: "app%", trigger: true },
    { schema: "app_", trigger: true },
  ];

  const other = { schema: "other%", trigger: false };

  expect(directSchemaTriggerGrant("app1", [...patterns, other], grantContext)).toBe(true);
  expect(
    directSchemaTriggerGrant(
      "app1",
      [...patterns, { schema: "app1", trigger: false }],
      grantContext
    )
  ).toBe(false);
  expect(
    directSchemaTriggerGrant("app1", patterns, { ...grantContext, activeRoles: "'writer'@'%'" })
  ).toBe(false);
});

test("MySQL partial revokes treats schema grant strings literally", () => {
  const grants = [
    { schema: "app_%", trigger: true },
    { schema: "app%", trigger: false },
  ];

  const context = { ...grantContext, semantics: "literal" } as const;

  expect(directSchemaTriggerGrant("app_%", grants, context)).toBe(true);
  expect(directSchemaTriggerGrant("app_1", grants, context)).toBe(false);
});

const forms = [
  "INSERT",
  "INSERT LOW_PRIORITY",
  "INSERT HIGH_PRIORITY IGNORE",
  "REPLACE",
  "REPLACE LOW_PRIORITY",
  "REPLACE DELAYED",
];

const notTransactional = {
  code: "E-DATA-SQL",
  message: "Every table touched by a write or its triggers must use InnoDB.",
};

async function refused(preflight: ReturnType<typeof writePreflight>) {
  try {
    await preflight;
  } catch (error) {
    if (error instanceof DataError) return error;
    throw error;
  }

  throw new Error("Preflight accepted a target it could not verify");
}

function fixture() {
  const { connection } = parseConnection({
    name: "preflight-test",
    url: Redacted.make(url!),
    foundIn: { kind: "manual" },
  })!;

  const table = `sf5_write_${crypto.randomUUID().replaceAll("-", "")}`;

  const source = new DataSource({
    id: table,
    name: table,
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

  const options = { ...sqlOptions(source, connection), allowPublicKeyRetrieval: true };

  return { db: new SQL(options), source, table, options, connection };
}

function writerFixture(options: ReturnType<typeof sqlOptions>, connection: DataConnection) {
  const user = `sf5_${crypto.randomUUID().slice(0, 8)}`;
  const password = crypto.randomUUID();
  const account = `'${user}'@'%'`;
  const writer = new SQL({ ...options, username: user, password });

  return {
    user,
    password,
    account,
    writer,
    connection: { ...connection, username: user, password: Redacted.make(password) },
  };
}

for (const form of forms) {
  test.skipIf(!url)(
    `MySQL preflight checks the storage engine after ${form} without INTO`,
    async () => {
      const { db, source, table: base } = fixture();
      const other = `${base}_other`;
      const statement = `${form} \`${other}\` VALUES (1)`;

      const preflight = (sql: string) =>
        db.begin((tx) => writePreflight(tx, source, undefined, sql, mode));

      try {
        await db.unsafe(`CREATE TABLE \`${other}\` (id INT) ENGINE=MyISAM`);
        expect(await refused(preflight(statement))).toMatchObject(notTransactional);

        await db.unsafe(`CREATE TABLE \`${base}\` (id INT) ENGINE=InnoDB`);
        await db.unsafe(
          `CREATE TRIGGER \`${base}_trigger\` AFTER INSERT ON \`${base}\` FOR EACH ROW ${statement}`
        );
        expect(await refused(preflight(`INSERT INTO \`${base}\` VALUES (1)`))).toMatchObject(
          notTransactional
        );
      } finally {
        await db.unsafe(`DROP TABLE IF EXISTS \`${base}\`, \`${other}\``);
        await db.close();
      }
    }
  );
}

test.skipIf(!url)(
  "MySQL preflight distinguishes invisible triggers from a verified catalog",
  async () => {
    const { db, source, table, options, connection } = fixture();
    const { password, account, writer } = writerFixture(options, connection);
    const target = `${identifier(source.database, "mysql")}.${identifier(table, "mysql")}`;

    const catalog = (
      connection: SQL
    ) => connection`SELECT ACTION_STATEMENT FROM information_schema.TRIGGERS
    WHERE EVENT_OBJECT_SCHEMA=${source.database} AND EVENT_OBJECT_TABLE=${table}`;

    const preflight = () =>
      writer.begin((tx) =>
        writePreflight(tx, source, undefined, `INSERT INTO ${target} VALUES (1)`, mode)
      );

    try {
      await db.unsafe(`CREATE TABLE ${target} (id INT) ENGINE=InnoDB`);
      await db.unsafe(
        `CREATE TRIGGER \`${table}_trigger\` BEFORE INSERT ON ${target} FOR EACH ROW SET NEW.id = NEW.id`
      );
      await db.unsafe(`CREATE USER ${account} IDENTIFIED BY '${password}'`);
      await db.unsafe(`GRANT SELECT, INSERT ON ${target} TO ${account}`);
      await db.unsafe(`GRANT SELECT ON mysql.func TO ${account}`);
      await db.unsafe(`GRANT SELECT ON performance_schema.user_defined_functions TO ${account}`);

      expect(await catalog(db)).toHaveLength(1);
      expect(await catalog(writer)).toHaveLength(0);
      expect(await preflight()).toBe("unverified-triggers");

      await db.unsafe(`GRANT TRIGGER ON ${target} TO ${account}`);
      expect(await catalog(writer)).toHaveLength(1);
      expect(await preflight()).toBe("triggers");
    } finally {
      await writer.close();
      await db.unsafe(`DROP TABLE IF EXISTS ${target}`);
      await db.unsafe(`DROP USER IF EXISTS ${account}`);
      await db.close();
    }
  }
);

function writeLayer(source: DataSource, connection: DataConnection) {
  const unavailable = () => Effect.fail(new Unsupported({ capability: "test" }));

  const sources = Layer.succeed(
    DataSources,
    DataSources.of({
      list: () => Effect.succeed([source]),
      refresh: () => Effect.succeed([source]),
      resolve: () => Effect.succeed({ source, connection, matchUrl: Redacted.make(url!) }),
      watch: () => Stream.empty,
      save: unavailable,
      remove: unavailable,
      label: unavailable,
      access: unavailable,
    })
  );

  return DataQueries.layer.pipe(
    Layer.provideMerge(Layer.merge(sources, QueryLog.layer)),
    Layer.provideMerge(approvalLayer())
  );
}

test.skipIf(!url)(
  "MySQL asks to run without preview and refuses an old preview after trigger access changes",
  async () => {
    const { db, source, table, options, connection } = fixture();
    const login = writerFixture(options, connection);
    const { user, password, account, writer } = login;
    const target = `${identifier(source.database, "mysql")}.${identifier(table, "mysql")}`;
    const sessionId = started.session.id;
    const sql = `UPDATE ${target} SET v=v WHERE id=?`;

    try {
      await db.unsafe(`CREATE TABLE ${target} (id INT PRIMARY KEY, v INT) ENGINE=InnoDB`);
      await db.unsafe(`CREATE USER ${account} IDENTIFIED BY '${password}'`);
      await db.unsafe(`GRANT SELECT ON ${target} TO ${account}`);
      // Prime MySQL's caching_sha2_password before the query pool opens its own connection.
      await writer`SELECT 1`;

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* seedDataSession;
            const queries = yield* DataQueries;
            const store = yield* EventStore;

            const ask = Effect.fnUntraced(function* (requestId: string) {
              const input = {
                sessionId,
                turn: started.turns[0]!.id,
                tool: "execute" as const,
                source: source.id,
                sql,
                params: [1],
                reason: "Test write",
                requestId,
              };

              const pending = yield* Effect.flip(queries.execute(input));

              if (!Predicate.isTagged(pending, "DataApprovalRequired")) throw pending;
              const model = yield* store.model;
              const card = model.sessions.get(sessionId)?.pending.get(pending.approvalId);

              if (!card) throw new Error("The write did not open an approval card");

              return { input, card };
            });

            const approve = (requestId: RequestId) =>
              store.commit({
                commandId: null,
                decide: (model) =>
                  Effect.succeed(
                    decideSession(model.sessions.get(sessionId), {
                      type: "approval.respond",
                      requestId,
                      decision: ApprovalDecision.cases.Allow.make({ remember: false }),
                      resolvedBy: "test",
                    }).events
                  ),
              });

            const unpreviewed = yield* ask("without-preview");
            expect(unpreviewed.card.title).toBe("Run without preview");
            expect(unpreviewed.card.dataWrite).toMatchObject({
              sql,
              params: [1],
              previewed: false,
              columns: [],
              before: [],
              after: [],
            });
            expect(unpreviewed.card.dataWrite?.note).toBe(
              "Not previewed: this database user can't see whether a table has triggers. Ask a database admin to check this user's direct TRIGGER grants."
            );
            yield* Effect.promise(() => db.unsafe(`GRANT UPDATE ON ${target} TO ${account}`));
            yield* approve(unpreviewed.card.id);
            expect((yield* queries.execute(unpreviewed.input)).affected).toBe(0);

            yield* Effect.promise(() => db.unsafe(`GRANT TRIGGER ON ${target} TO ${account}`));
            const previewed = yield* ask("preview-then-revoke");
            expect(previewed.card.dataWrite?.previewed).toBe(true);
            yield* Effect.promise(() => db.unsafe(`REVOKE TRIGGER ON ${target} FROM ${account}`));
            yield* approve(previewed.card.id);
            expect(yield* Effect.flip(queries.execute(previewed.input))).toMatchObject({
              code: "E-DATA-SQL",
              fix: "Request approval to run without preview.",
            });
          })
        ).pipe(
          Effect.provide(
            writeLayer(new DataSource({ ...sourceFields(source), user }), login.connection)
          )
        )
      );
    } finally {
      await writer.close();
      await db.unsafe(`DROP TABLE IF EXISTS ${target}`);
      await db.unsafe(`DROP USER IF EXISTS ${account}`);
      await db.close();
    }
  },
  60_000
);

test.skipIf(!url)(
  "MySQL users can commit grid edits without seeing triggers, but agent writes still need approval without preview",
  async () => {
    const { db, source, table, options, connection } = fixture();
    const login = writerFixture(options, connection);
    const { user, password, account, writer } = login;
    const target = `${identifier(source.database, "mysql")}.${identifier(table, "mysql")}`;
    const sessionId = started.session.id;

    try {
      await db.unsafe(`CREATE TABLE ${target} (id INT PRIMARY KEY, v INT) ENGINE=InnoDB`);
      await db.unsafe(`INSERT INTO ${target} VALUES (1, 10)`);
      await db.unsafe(`CREATE USER ${account} IDENTIFIED BY '${password}'`);
      await db.unsafe(`GRANT SELECT, UPDATE ON ${target} TO ${account}`);
      // Prime MySQL's caching_sha2_password before the query pool connects.
      await writer`SELECT 1`;

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* seedDataSession;
            const queries = yield* DataQueries;
            const store = yield* EventStore;

            const pending = yield* Effect.flip(
              queries.execute({
                sessionId,
                turn: started.turns[0]!.id,
                tool: "execute",
                source: source.id,
                sql: `UPDATE ${target} SET v=? WHERE id=?`,
                params: [30, 1],
                reason: "Test write",
                requestId: "unverified-grid-fixture",
              })
            );

            if (!Predicate.isTagged(pending, "DataApprovalRequired")) throw pending;
            const model = yield* store.model;
            const card = model.sessions.get(sessionId)?.pending.get(pending.approvalId);

            expect(card?.title).toBe("Run without preview");
            expect(card?.dataWrite?.previewed).toBe(false);

            const committed = yield* queries.commitEdits({
              sessionId,
              source: source.id,
              table: { schema: source.database, name: table },
              primaryKey: ["id"],
              edits: [{ key: [1], column: "v", before: 10, value: 20 }],
            });

            expect(committed.affected).toBe(1);
          })
        ).pipe(
          Effect.provide(
            writeLayer(new DataSource({ ...sourceFields(source), user }), login.connection)
          )
        )
      );

      const rows = await writer.unsafe<Array<{ id: number; v: number }>>(
        `SELECT id, v FROM ${target}`
      );

      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual({ id: 1, v: 20 });
    } finally {
      await writer.close();
      await db.unsafe(`DROP TABLE IF EXISTS ${target}`);
      await db.unsafe(`DROP USER IF EXISTS ${account}`);
      await db.close();
    }
  },
  60_000
);

test.skipIf(!url)(
  "MySQL preflight checks exact, wildcard and overlapping schema grants",
  async () => {
    const { db, source, table, options, connection } = fixture();
    const database = `${table}%`;
    const schema = identifier(database, "mysql");
    const target = `${schema}.${identifier(table, "mysql")}`;
    const { account, password, user, writer } = writerFixture({ ...options, database }, connection);
    const writerSource = new DataSource({ ...sourceFields(source), database, user });

    try {
      const [row] = await db<
        Array<{ semantics: unknown }>
      >`SELECT IF(@@GLOBAL.partial_revokes, 'literal', 'pattern') AS semantics`;

      const semantics = Schema.decodeUnknownSync(Schema.Literals(["literal", "pattern"]))(
        row?.semantics
      );

      const grant =
        semantics === "literal"
          ? schema
          : identifier(database.replaceAll(/[_%]/g, "\\$&"), "mysql");

      await db.unsafe(`CREATE DATABASE ${schema}`);
      await db.unsafe(`CREATE TABLE ${target} (id INT) ENGINE=InnoDB`);
      await db.unsafe(
        `CREATE TRIGGER ${schema}.${identifier(`${table}_trigger`, "mysql")} BEFORE INSERT ON ${target} FOR EACH ROW SET NEW.id = NEW.id`
      );
      await db.unsafe(`CREATE USER ${account} IDENTIFIED BY '${password}'`);
      await db.unsafe(`GRANT SELECT ON ${target} TO ${account}`);
      await db.unsafe(`GRANT SELECT ON mysql.func TO ${account}`);
      await db.unsafe(`GRANT SELECT ON performance_schema.user_defined_functions TO ${account}`);
      await db.unsafe(`GRANT TRIGGER ON ${grant}.* TO ${account}`);

      const preflight = () =>
        writer.begin(async (tx) => {
          await tx.unsafe(`USE ${schema}`);

          return writePreflight(
            tx,
            writerSource,
            undefined,
            `INSERT INTO ${target} VALUES (1)`,
            mode
          );
        });

      expect(await preflight()).toBe("triggers");

      if (semantics === "pattern") {
        const wildcard = identifier(`${table.slice(0, -1).replaceAll(/_/g, "\\_")}_%`, "mysql");

        await db.unsafe(`REVOKE TRIGGER ON ${grant}.* FROM ${account}`);
        await db.unsafe(`GRANT TRIGGER ON ${wildcard}.* TO ${account}`);
        expect(await preflight()).toBe("triggers");

        await db.unsafe(`GRANT SELECT ON ${grant}.* TO ${account}`);
        expect(await preflight()).toBe("unverified-triggers");

        await db.unsafe(`GRANT TRIGGER ON ${target} TO ${account}`);
        expect(await preflight()).toBe("triggers");
      }
    } finally {
      await writer.close();
      await db.unsafe(`DROP USER IF EXISTS ${account}`);
      await db.unsafe(`DROP DATABASE IF EXISTS ${schema}`);
      await db.close();
    }
  },
  60_000
);
