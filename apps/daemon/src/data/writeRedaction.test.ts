import { expect, test } from "bun:test";
import { DataSource, DataValueTags, type DataValue } from "@polaris/protocol";
import { dataValue } from "../mcp/tools/dataFormat.ts";
import { maskJsonCredentials } from "./jsonCredentials.ts";
import { credentialColumn, readParams, scrubWriteValue, writeParams } from "./writeRedaction.ts";
import { writePlan } from "./writeSql.ts";
import type { LexicalMode } from "./guard.ts";

for (const engine of ["postgres", "mysql"] as const) {
  const mode: LexicalMode = { engine, standardConformingStrings: true, sqlMode: "" };

  const source = new DataSource({
    id: "s",
    name: "app",
    engine,
    host: "localhost",
    port: 5432,
    database: "app",
    locality: "local",
    foundIn: { kind: "manual" },
    access: "read",
    writes: "ask",
    label: { text: "", colour: "none" },
  });

  const quote = engine === "postgres" ? '"' : "`";
  const p = (i: number) => (engine === "postgres" ? `$${i}` : "?");

  const scrub = (sql: string, params: ReadonlyArray<string | number>) =>
    writeParams(writePlan(sql, source, mode), mode, params, []);

  test(`${engine} RRV F13: credential assignment expressions scrub bindings, preserving unrelated params`, () => {
    expect(
      scrub(
        `UPDATE users SET v=${p(1)},${quote}password_hash${quote}=concat(${p(2)},${p(3)}) WHERE id=${p(4)}`,
        [1, "private-a", "private-b", 4]
      )
    ).toEqual([1, "[redacted]", "[redacted]", 4]);
    expect(
      scrub(
        `INSERT INTO users(v,api_token) VALUES(${p(1)},concat(${p(2)},'x')),(${p(3)},${p(4)})`,
        [1, "private-a", 2, "private-b"]
      )
    ).toEqual([1, "[redacted]", 2, "[redacted]"]);
    expect(scrub(`INSERT INTO users SELECT ${p(1)},${p(2)}`, [1, "private"])).toEqual([
      "[redacted]",
      "[redacted]",
    ]);
  });
}

test("Postgres RRV F13: a reused binding stays redacted at every occurrence", () => {
  const mode = { engine: "postgres" as const, standardConformingStrings: true };

  const source = new DataSource({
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

  const plan = writePlan("UPDATE users SET password_hash=$2,v=$1 WHERE id=$2", source, mode);
  expect(writeParams(plan, mode, [1, "private"], [])).toEqual([1, "[redacted]"]);
});

{
  const mode: LexicalMode = { engine: "postgres", standardConformingStrings: true };

  const source = new DataSource({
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

  const scrub = (sql: string, params: ReadonlyArray<DataValue>) =>
    writeParams(writePlan(sql, source, mode), mode, params, []);

  test("a credential inside a VALUES or SET tuple subquery hides its params (V-285)", () => {
    expect(
      scrub("INSERT INTO l (u, a) VALUES ((SELECT id FROM x WHERE api_token = $1), $2)", [
        "tok_9f",
        "ok",
      ])
    ).toEqual(["[redacted]", "ok"]);

    expect(
      scrub(
        "UPDATE x SET (password, n) = ($1, (SELECT n FROM s WHERE api_token = $2)) WHERE id = $3",
        ["pw", "tok_9f", 7]
      )
    ).toEqual(["[redacted]", "[redacted]", 7]);
  });

  test("a Json param's credential keys are hidden, whatever their value's type (V-286)", () => {
    const json = DataValueTags.cases.Json.make({
      text: '{"api_token":"tok_9f","password":["pw1"],"pin":987654,"name":"ok"}',
    });

    const [scrubbed] = scrub("UPDATE u SET cfg = $1", [json]);

    expect(JSON.stringify(scrubbed)).not.toMatch(/tok_9f|pw1|987654/);
    expect(JSON.stringify(scrubbed)).toContain("ok");
  });

  test("a read's Query Log params are hidden when its SQL names a credential (V-287)", () => {
    expect(
      readParams("SELECT id FROM sessions WHERE api_token = $1", ["tok_live_9f8e7d"], [])
    ).toEqual(["[redacted]"]);
    expect(readParams("SELECT id FROM orders WHERE id = $1", [42], [])).toEqual([42]);
  });
}

test("a read's params are hidden when a quoted name holds a credential's words (V-308)", () => {
  for (const sql of [
    'SELECT * FROM u WHERE "api-key"=$1',
    "SELECT * FROM u WHERE `private-key`=?",
    'SELECT * FROM u WHERE "recovery code"=$1',
    "SELECT * FROM u WHERE `recovery code`=?",
    "SELECT * FROM u WHERE [recovery code]=?",
    'SELECT * FROM u WHERE U&"\\0070assword"=$1',
  ])
    expect(readParams(sql, ["tok_9f8e"], []), sql).toEqual(["[redacted]"]);

  for (const sql of [
    "SELECT * FROM u WHERE name = $1 AND a-b > 0",
    'SELECT "first name" FROM u WHERE "zip code" = $1',
    "SELECT * FROM u WHERE note = 'recovery of code' AND name = $1",
  ])
    expect(readParams(sql, ["Ada"], []), sql).toEqual(["Ada"]);
});

test("an escaped credential key is masked in JSON that ends early (V-308)", () => {
  for (const text of [
    '{"\\u0070assword":"hunter2"',
    '{"a":{"api\\u005fkey":"hunter2",',
    '{"\\u0070ass\\word":"hunter2"',
    '{"\\u0070assword":"hunter2","\\u0070assword":"[redacted]"}',
  ])
    expect(maskJsonCredentials(text, credentialColumn), text).not.toContain("hunter2");

  const plain = '{"n\\u0061me":"Ada"';
  expect(maskJsonCredentials(plain, credentialColumn)).toBe(plain);
});

test("write approvals hide the credential shapes Data output hides, and only those (V-299)", () => {
  const credentials = [
    "Authorization: Basic YXBwOlMzQ1JFVC12YWwtMTIz",
    "X-Api-Key: S3CRET-val-123",
    "Cookie: session=S3CRET-val-123",
    "export DB_PASSWORD='S3CRET-val-123'",
    "mysqldump --password S3CRET-val-123 db",
    "CREATE USER app IDENTIFIED BY 'S3CRET-val-123'",
    '%{"api_key" => "S3CRET-val-123"}',
    "ENV DB_PASSWORD S3CRET-val-123",
  ];

  for (const text of credentials) {
    expect<unknown>(scrubWriteValue(text, []), text).toBe(dataValue(text, "note", []));

    for (const value of [
      scrubWriteValue(text, []),
      scrubWriteValue(DataValueTags.cases.Json.make({ text: JSON.stringify({ a: [text] }) }), []),
      scrubWriteValue(DataValueTags.cases.Truncated.make({ preview: text, bytes: 90_000 }), []),
    ])
      expect(JSON.stringify(value), text).not.toMatch(/S3CRET|YXBwOlMz/);
  }

  for (const value of [
    "Ship to 12 Main St; retries=3",
    "line one\nline two",
    42,
    null,
    DataValueTags.cases.Json.make({ text: '{"n":100.001000000000000001,"note":"paid é"}' }),
    DataValueTags.cases.Timestamp.make({ iso: "2026-10-30T10:00:00+02:00" }),
  ])
    expect(scrubWriteValue(value, [])).toEqual(value);
});
