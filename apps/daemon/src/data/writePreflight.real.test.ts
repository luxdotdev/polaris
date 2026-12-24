import { expect, test } from "bun:test";
import { SQL } from "bun";
import { DataError, DataSource } from "@polaris/protocol";
import { Redacted } from "effect";
import { parseConnection } from "./connection.ts";
import { sqlOptions } from "./pools.ts";
import { writePreflight } from "./writePreflight.ts";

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

  throw new Error("Preflight accepted a nontransactional target");
}

for (const form of forms) {
  test.skipIf(!url)(
    `MySQL preflight checks the storage engine after ${form} without INTO`,
    async () => {
      const { connection } = parseConnection({
        name: "preflight-test",
        url: Redacted.make(url!),
        foundIn: { kind: "manual" },
      })!;

      const base = `sf5_write_${crypto.randomUUID().replaceAll("-", "")}`;
      const other = `${base}_other`;

      const source = new DataSource({
        id: base,
        name: base,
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

      const db = new SQL({ ...sqlOptions(source, connection), allowPublicKeyRetrieval: true });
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
