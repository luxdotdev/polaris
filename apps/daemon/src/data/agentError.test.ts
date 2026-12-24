/** What an agent reads of an error, from messages real PostgreSQL 17 and MySQL 8.4 sent. */
import { expect, test } from "bun:test";
import { Redacted } from "effect";
import type { AgentStatement, ServerFailure } from "./agentError.ts";
import { queryError } from "./queryError.ts";

const pg = (sql: string): AgentStatement => ({ engine: "postgres", sql, database: "app" });

const my = (sql: string): AgentStatement => ({ engine: "mysql", sql, database: "app" });

const told = (agent: AgentStatement, cause: ServerFailure) => {
  const code = `ERR_${agent.engine.toUpperCase()}_SERVER_ERROR`;
  const location = { sql: agent.sql, prefix: "" };

  return queryError(Object.assign(new Error("fallback"), { code }, cause), [], { agent, location });
};

test.each([
  [
    "a position from a type name parsed out of a row",
    pg("SELECT password::regtype FROM eu"),
    {
      errno: "42601",
      message: 'syntax error at or near "password"',
      position: "8",
      where: 'invalid type name "S3CRET password"',
    },
    "A syntax error, or a value that couldn't be parsed (42601)",
  ],
  [
    "names and a code a function's RAISE filled from a row",
    pg("SELECT rz()"),
    {
      errno: "23505",
      message: "S3CRET",
      table: "S3CRET",
      constraint: "S3CRET",
      file: "pl_exec.c",
    },
    "A value repeats one that must be unique (23505)",
  ],
  [
    "a code no server defines",
    pg("SELECT rz()"),
    { errno: "S3CRT", message: "S3CRET", file: "pl_exec.c" },
    "The database refused this",
  ],
  [
    "a translated message",
    pg("SELECT password::int FROM eu"),
    { errno: "22P02", message: "ungültige Eingabesyntax für Typ integer: »S3CRET«" },
    "A value isn't valid input for its type (22P02)",
  ],
  [
    "a value that ends like the message does",
    my("INSERT INTO wt SELECT id, password FROM wu"),
    { errno: 1062, message: "Duplicate entry 'x' for key 'S3CRET' for key 'wt.p'" },
    "A value repeats one that must be unique, 'wt' (1062)",
  ],
  [
    "a missing table MySQL names but the agent didn't",
    my("SELECT rz()"),
    { errno: 1146, message: "Table 'app.S3CRET' doesn't exist" },
    "A table doesn't exist (1146)",
  ],
  [
    "syntax MySQL quotes but the agent didn't write",
    my("SELECT rz()"),
    { errno: 1064, message: "… to use near 'S3CRET' at line 1" },
    "You have an error in your SQL syntax at line 1",
  ],
])("%s stays out", (_, agent, cause, message) => {
  const error = told(agent, cause);

  expect(error.message).toBe(message);
  expect(error.fix).toContain("isn't shown to agents");
  expect(error.position).toBeUndefined();
});

test("a failure that isn't the database's own error is not quoted", () => {
  const error = queryError(new Error('Expected number, got "S3CRET"'), [], {
    agent: pg("SELECT password FROM eu"),
  });

  expect(error.message).toBe("The database query failed.");
});

test.each([
  ["25006", "E-DATA-READ-ONLY"],
  ["57014", "E-DATA-TIMEOUT"],
  ["28P01", "E-DATA-UNREACHABLE"],
] as const)("%s keeps its Data code without the database's words", (errno, code) => {
  const error = told(pg("SELECT 1"), { errno, message: "S3CRET" });

  expect(error.code).toBe(code);
  expect(error.message).not.toContain("S3CRET");
});

test("a credential in the agent's own SQL is scrubbed from the echo", () => {
  const error = queryError(
    Object.assign(new Error('relation "topsecretword" does not exist'), {
      code: "ERR_POSTGRES_SERVER_ERROR",
      errno: "42P01",
      position: "15",
    }),
    [Redacted.make("topsecretword")],
    { agent: pg("SELECT * FROM topsecretword") }
  );

  expect(error.message).toBe('relation "[redacted]" does not exist');
});

test("the user's own read keeps the database's message", () => {
  const message = 'invalid input syntax for type integer: "S3CRET"';
  const cause = Object.assign(new Error(message), { errno: "22P02" });

  expect(queryError(cause, []).message).toBe(message);
});
