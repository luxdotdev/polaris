import { expect, test } from "bun:test";
import { SQL } from "bun";
import { DataError, DataSource } from "@polaris/protocol";
import { Redacted } from "effect";
import { parseConnection } from "./connection.ts";
import { sqlOptions } from "./pools.ts";
import { writePreflight } from "./writePreflight.ts";
import { identifier } from "./writeSql.ts";

const url = process.env.POLARIS_TEST_MYSQL_URL;

const mode = { engine: "mysql", sqlMode: "" } as const;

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

async function refused(preflight: Promise<boolean>) {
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

  return { db: new SQL(options), source, table, options };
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
  "MySQL preflight refuses to guess whether an empty trigger catalog means no triggers",
  async () => {
    const { db, source, table, options } = fixture();
    const user = `sf5_${crypto.randomUUID().slice(0, 8)}`;
    const password = crypto.randomUUID();
    const account = `'${user}'@'%'`;
    const target = `${identifier(source.database, "mysql")}.${identifier(table, "mysql")}`;
    const writer = new SQL({ ...options, username: user, password });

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
      const refusal = await refused(preflight());
      expect(refusal.code).toBe("E-DATA-SQL");
      expect(refusal.fix).toContain("direct TRIGGER grant");

      await db.unsafe(`GRANT TRIGGER ON ${target} TO ${account}`);
      expect(await catalog(writer)).toHaveLength(1);
      expect(await preflight()).toBe(true);
    } finally {
      await writer.close();
      await db.unsafe(`DROP TABLE IF EXISTS ${target}`);
      await db.unsafe(`DROP USER IF EXISTS ${account}`);
      await db.close();
    }
  }
);
