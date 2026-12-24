/** What an approval's SQL hides and refuses, with the statement's own credential positions (V-556). */
import { expect, test } from "bun:test";
import { DataSource } from "@polaris/protocol";
import { Effect, Redacted } from "effect";
import { registerLiveRedaction } from "../secrets/liveRedaction.ts";
import { sessionRedaction } from "../secrets/sessionRedaction.ts";
import type { LexicalMode } from "./guard.ts";
import { APPROVAL_SQL_LIMIT, approvalText } from "./writeApprovalText.ts";
import { definesRoutine, literalRanges } from "./writeRedaction.ts";
import { writePlan } from "./writeSql.ts";

const MODES = {
  postgres: { engine: "postgres", standardConformingStrings: true },
  mysql: { engine: "mysql", sqlMode: "" },
} as const satisfies Record<string, LexicalMode>;

const source = (engine: "postgres" | "mysql") =>
  new DataSource({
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

const show = (
  sql: string,
  {
    engine = "postgres",
    password = "pg-password",
    columns = ["id", "note"],
  }: {
    readonly engine?: "postgres" | "mysql";
    readonly password?: string;
    readonly columns?: ReadonlyArray<string>;
  } = {}
) => {
  const mode = MODES[engine];
  const plan = writePlan(sql, source(engine), mode);
  const table = plan.target && { schema: "public", table: plan.target.table, columns };

  return approvalText(sql, mode, {
    known: [Redacted.make(password)],
    credentials: literalRanges(plan, mode, table),
    names: table ? [table.schema, table.table, ...columns] : [],
    routine: definesRoutine(plan, mode),
  }).text;
};

test.each([
  // The reported statement deletes every row; its card read `WHERE token=[redacted]`.
  "DELETE FROM t WHERE token=token/**/OR/**/true",
  "DELETE FROM t WHERE password = password OR 1 = 1 -- the token",
  "UPDATE t SET note = 'x' WHERE pwd=api_key OR secret:: text = note",
  "UPDATE t SET api_token = $1 WHERE data->>'password' = $2",
])("code beside a credential's name stays in full: %s", (sql) => {
  expect(show(sql)).toBe(sql);
});

test.each([
  [
    "DELETE FROM t WHERE token='tok_1'/**/OR/**/true",
    "DELETE FROM t WHERE token=[redacted]/**/OR/**/true",
  ],
  [
    "UPDATE t SET pin = 1234, v = 5 WHERE id = 7",
    "UPDATE t SET pin = [redacted], v = 5 WHERE id = 7",
  ],
  [
    "INSERT INTO t (id, password) VALUES (1, 'hunter2')",
    "INSERT INTO t (id, password) VALUES (1, [redacted])",
  ],
  [
    "UPDATE t SET note = 'postgres://u:pw@db/app' WHERE id = 1",
    "UPDATE t SET note = [redacted] WHERE id = 1",
  ],
  [
    "UPDATE t SET note = 'is pg-password' WHERE id = 1",
    "UPDATE t SET note = [redacted] WHERE id = 1",
  ],
  [
    "INSERT INTO api_tokens VALUES (1, 'x')",
    "INSERT INTO api_tokens VALUES ([redacted], [redacted])",
  ],
  [
    "CREATE TABLE u (id int, token varchar(64) DEFAULT 'x')",
    "CREATE TABLE u (id int, token varchar(64) DEFAULT [redacted])",
  ],
])("a literal that stands for a credential is hidden whole: %s", (sql, shown) => {
  expect(show(sql)).toBe(shown);
});

test("an INSERT without a column list hides only the credential columns' values", () => {
  expect(
    show("INSERT INTO users VALUES (1, 'ada', 'hunter2')", { columns: ["id", "name", "password"] })
  ).toBe("INSERT INTO users VALUES (1, 'ada', [redacted])");
});

test("MySQL's joined strings and byte literals can't carry a known secret past the card", () => {
  const hex = Buffer.from("pg-password").toString("hex");

  expect(show("UPDATE t SET note = 'pg-' 'password'", { engine: "mysql" })).toBe(
    "UPDATE t SET note = [redacted] [redacted]"
  );
  expect(show(`UPDATE t SET note = 0x${hex}`, { engine: "mysql" })).toBe(
    "UPDATE t SET note = [redacted]"
  );
});

test.each([
  ["a comment", "DELETE FROM t WHERE id = 1 /* pg-password */"],
  ["a comment that spells one out", "DELETE FROM t WHERE id = 1 -- password=hunter2"],
  ["an identifier that spells one out", 'UPDATE t SET note = "password=hunter2" WHERE id = 1'],
  ["an identifier", 'UPDATE t SET note = "pg-password" WHERE id = 1'],
  ["a line-continued string", "UPDATE t SET note = 'pg-password'\n -- x\n 'more' WHERE id = 1"],
  ["a routine", "CREATE FUNCTION f() RETURNS text LANGUAGE sql AS $$ SELECT 'pg-password' $$"],
])("a known secret in %s refuses the approval", (_, sql) => {
  expect(() => show(sql)).toThrow("can't be shown");
});

test("the refusal says to use a parameter and never quotes the secret", () => {
  let refused: unknown;

  try {
    show("DELETE FROM t WHERE id = 1 /* pg-password */");
  } catch (error) {
    refused = error;
  }

  expect(refused).toMatchObject({
    code: "E-DATA-SQL",
    message:
      "This statement holds a secret outside a string or number, so it can't be shown for approval.",
    fix: "Take the secret out of the names and comments. Pass the value as a parameter instead.",
  });
});

test("a password that is also the table's own name doesn't stop its writes", () => {
  expect(show("DELETE FROM notes WHERE id = 1", { password: "notes" })).toBe(
    "DELETE FROM notes WHERE id = 1"
  );
  expect(() => show("DELETE FROM t WHERE id = 1 /* notes */", { password: "notes" })).toThrow(
    "can't be shown"
  );
  expect(() => show("DELETE FROM notes WHERE id = notes-1", { password: "notes-1" })).toThrow(
    "can't be shown"
  );
});

test("a live Secret Request value is hidden in a literal and refused outside one", () => {
  const live = <A>(run: () => A) =>
    Effect.runSync(
      Effect.scoped(
        registerLiveRedaction(() => sessionRedaction(["pw-7Hq2xLmT9vB4"])).pipe(Effect.map(run))
      )
    );

  expect(live(() => show("UPDATE t SET note = 'pw-7Hq2xLmT9vB4'"))).toBe(
    "UPDATE t SET note = [redacted]"
  );
  expect(() => live(() => show("UPDATE t SET note = '' /* pw-7Hq2xLmT9vB4 */"))).toThrow(
    "can't be shown"
  );
});

test("SQL past the limit is refused, not cut", () => {
  const sql = (length: number) => {
    const head = "UPDATE t SET note = '";

    return `${head}${"x".repeat(length - head.length - 1)}'`;
  };

  expect(show(sql(APPROVAL_SQL_LIMIT))).toHaveLength(APPROVAL_SQL_LIMIT);
  expect(() => show(sql(APPROVAL_SQL_LIMIT + 1))).toThrow("too long to show for approval");
});

test("text-direction characters are refused, and an emoji in a string is not", () => {
  expect(() => show("DELETE FROM t WHERE note = '\u202e1=1 RO'")).toThrow("text-direction");
  expect(() => show("DELETE FROM t WHERE no\u200bte = 'a'")).toThrow("invisible");
  // PostgreSQL ends the comment at the carriage return, so `OR true` runs.
  expect(() => show("DELETE FROM t WHERE id = 1 -- one\rOR true")).toThrow("invisible");
  const family = "UPDATE t SET note = '👨‍👩‍👧'";
  expect(show(family)).toBe(family);
});
