import { expect, test } from "bun:test";
import { DataSource, DataValueTags, dataJsonBytes } from "@polaris/protocol";
import { Redacted } from "effect";
import { parseConnection } from "./connection.ts";
import { cappedPreview, writePreview, type WriteInput } from "./writeExecution.ts";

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

const connection = parseConnection({
  name: "app",
  url: Redacted.make("postgres://u:source-credential@localhost/app"),
  foundIn: { kind: "manual" },
})!.connection;

const input: WriteInput = {
  source,
  connection,
  sql: "UPDATE items SET password_hash=$1",
  params: ["new-private"],
  dryRun: true,
};

const table = {
  sql: '"public"."items"',
  schema: "public",
  table: "items",
  primaryKey: ["id"],
  keyTypes: ["integer"],
  columns: ["id"],
};

test("RRV F3: redacted credentials retain changed and unchanged facts without either value", () => {
  const preview = cappedPreview(
    {
      columns: [
        { name: "id", type: 23 },
        { name: "password_hash", type: 25 },
      ],
      rows: [
        [1, "old-private"],
        [2, "same-private"],
      ],
    },
    [
      [1, "new-private"],
      [2, "same-private"],
    ],
    input
  );

  expect(preview.redactedCells).toEqual([
    { row: 0, column: 1, changed: true },
    { row: 1, column: 1, changed: false },
  ]);
  expect(preview.before).toEqual([
    [1, "[redacted]"],
    [2, "[redacted]"],
  ]);
  expect(preview.after).toEqual([
    [1, "[redacted]"],
    [2, "[redacted]"],
  ]);
  expect(JSON.stringify(preview)).not.toContain("private");
});

test("RRV F8: preview facts distinguish row caps, clipping and key reads without prose or sequence claims", () => {
  const preview = writePreview(
    input,
    table,
    {
      affected: 25,
      identity: "identity",
      before: {
        columns: [
          { name: "id", type: 23 },
          { name: "v", type: 25 },
        ],
        rows: [
          [1, "a"],
          [2, "b"],
        ],
        raw: undefined,
      },
      after: {
        rows: [
          [1, "x".repeat(17000)],
          [2, "c"],
        ],
        truncated: true,
      },
    },
    []
  );

  expect(preview.note).toBe("");
  expect(preview.previewFacts).toEqual({
    capped: true,
    truncated: true,
    readByKey: true,
    sequences: false,
  });
  expect(preview.after).toEqual([]);
});

test("RRV F3: redaction metadata shares the bounded display budget", () => {
  const columns = Array.from({ length: 100 }, (_, i) => ({ name: `secret_${i}`, type: 25 }));
  const rows = Array.from({ length: 20 }, () => columns.map(() => "sensitive"));
  const preview = cappedPreview({ columns, rows }, rows, input);
  expect(preview.truncated).toBe(true);
  expect(dataJsonBytes(preview)).toBeLessThan(16000);
  expect(preview.redactedCells.every(({ row }) => row < preview.before.length)).toBe(true);
});

test("RRV F9: INSERT after rows carry database-filled columns and sequence facts", () => {
  const raw = Object.assign([[Buffer.from("41"), Buffer.from("7")]], {
    columns: [
      { name: "id", type: 23 },
      { name: "v", type: 23 },
    ],
  });

  const preview = writePreview(
    { ...input, sql: "INSERT INTO items(v) VALUES(7)" },
    table,
    {
      affected: 1,
      identity: "identity",
      before: { columns: [], rows: [] },
      after: { rows: [], truncated: false },
      insert: { raw, identity: "identity", databaseFilledColumns: ["id"], sequences: true },
    },
    []
  );

  expect(preview.after).toEqual([[41, 7]]);
  expect(preview.databaseFilledColumns).toEqual(["id"]);
  expect(preview.previewFacts).toEqual({
    capped: false,
    truncated: false,
    readByKey: false,
    sequences: true,
  });
  expect(preview.note).toBe("");
});

test("a Json cell's credential keys are hidden in the preview, duplicates included (V-286)", () => {
  const json = DataValueTags.cases.Json.make({
    text: '{"api_token":"tok_9f","api_token":"[redacted]","name":"ok","password":{"v":"pw1"}}',
  });

  const preview = cappedPreview(
    { columns: [{ name: "cfg", type: 114 }], rows: [[json]] },
    [[json]],
    input
  );

  expect(JSON.stringify(preview)).not.toContain("tok_9f");
  expect(JSON.stringify(preview)).not.toContain("pw1");
  expect(JSON.stringify(preview)).toContain("ok");
});

test("every before and after cell of a table named like a credential is hidden (V-269 rule)", () => {
  const preview = writePreview(
    input,
    { ...table, table: "api_tokens" },
    {
      affected: 1,
      identity: "identity",
      before: {
        columns: [
          { name: "id", type: 23 },
          { name: "value", type: 25 },
        ],
        rows: [[1, "tok-old"]],
      },
      after: { rows: [[1, "tok-new"]], truncated: false },
    },
    []
  );

  expect(JSON.stringify(preview)).not.toContain("tok-");
  expect(preview.redactedCells).toContainEqual({ row: 0, column: 1, changed: true });
});

test("a change that only touches a scrubbed credential is still reported (V-299)", () => {
  const preview = cappedPreview(
    {
      columns: [
        { name: "id", type: 23 },
        { name: "headers", type: 25 },
      ],
      rows: [
        [1, "X-Api-Key: old-private"],
        [2, "X-Api-Key: same-private"],
      ],
    },
    [
      [1, "X-Api-Key: new-private"],
      [2, "X-Api-Key: same-private"],
    ],
    input
  );

  expect(JSON.stringify(preview)).not.toContain("private");
  expect(preview.redactedCells).toEqual([{ row: 0, column: 1, changed: true }]);
});
