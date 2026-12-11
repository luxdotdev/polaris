import { expect, test } from "bun:test";
import { DataSource } from "@polaris/protocol";
import { Effect } from "effect";
import { registerLiveRedaction } from "../secrets/liveRedaction.ts";
import { sessionRedaction } from "../secrets/sessionRedaction.ts";
import type { LexicalMode } from "./guard.ts";
import { readParams, scrubLogText, writeParams } from "./writeRedaction.ts";
import { writePlan } from "./writeSql.ts";

const SECRET = "pw-7Hq2xLmT9vB4";

const MODE: LexicalMode = { engine: "postgres", standardConformingStrings: true };

const SOURCE = new DataSource({
  id: "s",
  name: "app",
  engine: "postgres",
  host: "localhost",
  port: 5432,
  database: "app",
  locality: "local",
  foundIn: { kind: "manual" },
  access: "read",
  writes: "ask",
  label: { text: "", colour: "none" },
});

const whileLive = <A>(run: () => A) =>
  Effect.runSync(
    Effect.scoped(
      registerLiveRedaction(() => sessionRedaction([SECRET])).pipe(Effect.map(() => run()))
    )
  );

test("the Data Query Log and write approvals mask a live Secret Request value (V-303)", () => {
  const sql = `UPDATE orders SET note = $1 WHERE note = '${SECRET}'`;

  const shown = whileLive(() => ({
    log: scrubLogText(sql),
    read: readParams("SELECT * FROM orders WHERE note = $1", [`a ${SECRET} b`], []),
    write: writeParams(writePlan(sql, SOURCE, MODE), MODE, [`x${SECRET}`, 7], []),
  }));

  expect(JSON.stringify(shown)).not.toContain(SECRET);
  expect(shown.log).toBe("UPDATE orders SET note = $1 WHERE note = '[secret]'");
  expect(shown.write[1]).toBe(7);
});

test("a write to a credential table hides its params when only the resolved name shows it", () => {
  const plan = writePlan("UPDATE items SET note = $1 WHERE id = $2", SOURCE, MODE);

  expect(writeParams(plan, MODE, ["hunter2", 7], [], { schema: "vault", table: "items" })).toEqual([
    "[redacted]",
    "[redacted]",
  ]);
  expect(writeParams(plan, MODE, ["hunter2", 7], [], { schema: "public", table: "items" })).toEqual(
    ["hunter2", 7]
  );
});
