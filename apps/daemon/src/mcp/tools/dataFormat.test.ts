import { expect, test } from "bun:test";
import { DataValueTags, QueryResult, scrubCredentials } from "@polaris/protocol";
import { dataValue, queryView } from "./dataFormat.ts";

test("an earlier duplicate credential key is masked when the last one already says [redacted] (V-294)", () => {
  for (const text of [
    '{"api_token":["REAL_SECRET"],"api_token":"[redacted]"}',
    '{"pin":987654,"pin":"[redacted]"}',
  ]) {
    const shown = dataValue(DataValueTags.cases.Json.make({ text }), "meta", []);

    expect(JSON.stringify(shown)).not.toMatch(/REAL_SECRET|987654/);
  }
});

test("Json without a credential key keeps its own text", () => {
  const text = '{ "name": "ok",  "n": 1 }';

  expect(dataValue(DataValueTags.cases.Json.make({ text }), "meta", [])).toBe(text);
});

/** queryView of one row whose single column `name` holds a stored password. */
const shownAs = (sql: string, name: string) =>
  queryView(
    new QueryResult({
      queryId: "q",
      columns: [{ name, type: "text" }],
      rows: [["hunter2-S3CRET"]],
      returned: 1,
      rowCount: 1,
      truncated: false,
      elapsedMs: 1,
    }),
    [],
    sql
  ).data.rows[0]![0];

test("a credential column read under another name, in an aggregate, expression or whole row is hidden (V-310)", () => {
  // Each statement and the result column name PostgreSQL or MySQL gives it.
  const reads: ReadonlyArray<readonly [string, string]> = [
    ["SELECT password AS p FROM users", "p"],
    ["SELECT password p FROM users", "p"],
    ["SELECT u FROM users u", "u"],
    ['SELECT u, "id" FROM users u', "u"],
    ["SELECT u, `id` FROM users u", "u"],
    ['SELECT "on" FROM users "on"', "on"],
    ["SELECT `where` FROM users AS `where`", "where"],
    [`SELECT 'a"', u FROM users u WHERE '"' = '"'`, "u"],
    ['SELECT u, "id"FROM"users" u', "u"],
    ['SELECT "t"from"accounts" t', "t"],
    ["SELECT `t`from`accounts` t", "t"],
    [`SELECT '"', u, "id"FROM"users" u`, "u"],
    ["SELECT string_agg(password, ',') FROM users", "string_agg"],
    ["SELECT max(password) FROM users", "max"],
    ["SELECT password || '' FROM users", "?column?"],
    ["SELECT json_agg(password) FROM users", "json_agg"],
    ["SELECT * FROM (SELECT password FROM users) s(v)", "v"],
    ["SELECT * FROM (SELECT password v FROM users) s", "v"],
    ["SELECT row_to_json(u) FROM users u", "row_to_json"],
    ["SELECT to_jsonb(users.*) FROM users", "to_jsonb"],
    ["SELECT email FROM users UNION ALL SELECT password FROM users", "email"],
    ["SELECT x.p FROM (SELECT password/**/p FROM users) x", "p"],
    ["SELECT id, CASE WHEN true THEN password END id FROM users", "id"],
    ["SELECT /* , x, */ CASE WHEN true THEN password END x FROM users", "x"],
    ["SELECT id, password||$$$$id FROM users", "id"],
    ["SELECT u.record_out FROM users u", "record_out"],
    ["SELECT 0 AS a, '' AS b FROM users WHERE 1=0 UNION ALL SELECT * FROM users", "b"],
    [`SELECT p FROM (SELECT 'x"' AS a, password AS p FROM users) s WHERE '"' = '"'`, "p"],
  ];

  for (const [sql, name] of reads) expect(shownAs(sql, name), sql).toBe("[redacted]");
});

test("a read the column check can't follow hides every column, even with no credential word", () => {
  const reads: ReadonlyArray<readonly [string, string]> = [
    ["SELECT b FROM accounts AS t(a, b)", "b"],
    ["SELECT b FROM accounts t(a, b)", "b"],
    ["WITH c(x) AS (SELECT * FROM accounts) SELECT x FROM c", "x"],
    ["WITH a AS (SELECT 1), c (x) AS (SELECT * FROM accounts) SELECT x FROM c", "x"],
    ["WITH c /* list */ (x) AS (SELECT * FROM accounts) SELECT x FROM c", "x"],
    ["SELECT b FROM accounts t -- list\n(a, b)", "b"],
    ['WITH "select"(x) AS (SELECT * FROM accounts) SELECT x FROM "select"', "x"],
    ['SELECT U&"p\\0061ss" AS note FROM accounts', "note"],
    ['SELECT "pa""ss" AS note FROM accounts', "note"],
  ];

  for (const [sql, name] of reads) expect(shownAs(sql, name), sql).toBe("[redacted]");
  expect(shownAs("SELECT note FROM accounts a WHERE a.id IN (1, 2)", "note")).toBe(
    "hunter2-S3CRET"
  );
});

test("plain columns of a read that names a credential stay visible", () => {
  const reads: ReadonlyArray<readonly [string, string]> = [
    ["SELECT id, email FROM users WHERE password IS NOT NULL", "email"],
    [
      "SELECT u.email FROM users u JOIN orders o ON o.user_id = u.id WHERE u.token IS NULL",
      "email",
    ],
    ['SELECT "Email" FROM users WHERE token IS NULL', "Email"],
    ["SELECT email, count(*) FROM users GROUP BY email", "count"],
  ];

  for (const [sql, name] of reads) expect(shownAs(sql, name), sql).toBe("hunter2-S3CRET");
});

test("credential values in spaced =>, PHP-serialized, netrc and Dockerfile ENV text are hidden (V-271)", () => {
  const cells = [
    'array ( "password" => "S3CRET-val-123", )',
    '%{"api_key" => "S3CRET-val-123"}',
    '{:password => "S3CRET-val-123"}',
    'a:1:{s:8:"password";s:14:"S3CRET-val-123";}',
    "machine h login app password S3CRET-val-123",
    "machine h\n  login app\n  password S3CRET-val-123",
    "ENV DB_PASSWORD S3CRET-val-123",
  ];

  // A database row reaches Data output after the shared scrub, which takes the arrow's `>` first.
  for (const cell of [...cells, ...cells.map((text) => scrubCredentials(text))])
    expect(dataValue(cell, "note", []), cell).not.toContain("S3CRET");

  for (const cell of ['"name" => "bob"', "ENV PATH /usr/bin", "x => y"])
    expect(dataValue(cell, "note", [])).toBe(cell);
});

test("a column named for a credential with a qualifier after it is hidden (V-233)", () => {
  const hidden =
    "password_old password_new password_confirmation password_bcrypt password_sha256 api_key_live api_key_prod secret_live stripe_secret_test access_token_prod private_key_rsa db_password_ro";

  for (const name of hidden.split(" "))
    expect(dataValue("S3CRET", name, []), name).toBe("[redacted]");

  for (const name of "password_reset_at token_count file_hash max_tokens token_type secret_name otp_enabled".split(
    " "
  ))
    expect(dataValue("visible", name, []), name).toBe("visible");
});

test("a read says why a view's values are hidden, in its text and its data (V-521)", () => {
  const hiddenNote = "Some values are [redacted] because of a view.";

  const result = Object.assign(
    new QueryResult({
      queryId: "q",
      columns: [{ name: "p", type: "text" }],
      rows: [["[redacted]"]],
      returned: 1,
      rowCount: 1,
      truncated: false,
      elapsedMs: 1,
    }),
    { credentialsHidden: true, hiddenNote }
  );

  const view = queryView(result);
  expect(view.text).toEndWith(`\n${hiddenNote}`);
  expect(view.data.summary).toEndWith(`\n${hiddenNote}`);
});
