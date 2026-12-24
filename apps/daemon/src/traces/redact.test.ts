import { expect, test } from "bun:test";
import { attributes, redactArgv } from "./redact.ts";

const strings = (...values: ReadonlyArray<string>) => ({
  arrayValue: { values: values.map((stringValue) => ({ stringValue })) },
});

// V-210: a flag and its value sit in different elements of any argv-like array.
test.each([
  ["process.args", strings("--password", "hunter2"), "--password [redacted]"],
  ["tool.argv", strings("mysql", "-u", "root", "-phunter2"), "mysql -u root -p[redacted]"],
  ["process.command_args", strings("app", "--password", "my secret"), "app --password [redacted]"],
])("an argv-like %s array is redacted as one command line", (key, value, expected) => {
  expect(attributes([{ key, value }])[key]).toBe(expected);
});

test("a string array with no credential keeps its elements", () => {
  expect(
    attributes([{ key: "process.args", value: strings("git", "commit", "--author", "Ann") }])
  ).toEqual({
    "process.args": ["git", "commit", "--author", "Ann"],
  });
});

test("redactArgv quotes an argument with spaces so its whole value is hidden", () => {
  expect(redactArgv(["curl", "--password", "correct horse"])).toBe("curl --password [redacted]");
});

// V-212, V-213, V-219: harmless keys keep their values and text keeps everything but the credential.
test("attributes keep harmless keys and partially redacted text", () => {
  const stored = attributes([
    { key: "code.author", value: { stringValue: "Ann" } },
    { key: "authority", value: { stringValue: "example.com" } },
    { key: "gen_ai.usage.input_tokens", value: { stringValue: "512" } },
    {
      key: "log.message",
      value: { stringValue: "request done input_tokens=512 password=hunter2" },
    },
    { key: "status", value: { stringValue: "A basic example failed" } },
    { key: "process.command_line", value: { stringValue: "git commit --author Ann" } },
  ]);

  expect(stored).toEqual({
    "code.author": "Ann",
    authority: "example.com",
    "gen_ai.usage.input_tokens": "512",
    "log.message": "request done input_tokens=512 password=[redacted]",
    status: "A basic example failed",
    "process.command_line": "git commit --author Ann",
  });
});

const kvlist = (entries: Record<string, string>) => ({
  kvlistValue: {
    values: Object.entries(entries).map(([key, stringValue]) => ({ key, value: { stringValue } })),
  },
});

// V-245 and V-210 (S1 round 2): name/value pairs, tuples and mixed argv arrays hide the value.
test("attributes hide the value of a sensitive name/value pair, tuple or mixed argv", () => {
  const stored = attributes([
    { key: "env", value: kvlist({ name: "DB_PASSWORD", value: "hunter2" }) },
    { key: "hdr", value: strings("x-api-key", "abc123") },
    {
      key: "argv",
      value: {
        arrayValue: {
          values: [{ stringValue: "--password" }, { intValue: 5 }, { stringValue: "hunter2" }],
        },
      },
    },
    { key: "plain", value: kvlist({ name: "region", value: "us-east-1" }) },
    { key: "headers", value: strings("accept", "json", "x-api-key", "abc123") },
  ]);

  expect(stored).toEqual({
    env: { name: "DB_PASSWORD", value: "[redacted]" },
    hdr: ["x-api-key", "[redacted]"],
    argv: "--password [redacted]",
    plain: { name: "region", value: "us-east-1" },
    headers: ["accept", "json", "x-api-key", "[redacted]"],
  });
});

// V-256 (ENG-1643): short and prefixed name/value keys, in any order.
test("attributes hide the value beside a sensitive name under any spelling of the pair", () => {
  const pairs: ReadonlyArray<readonly [string, string, string]> = [
    ["name", "DB_PASSWORD", "val"],
    ["header.name", "x-api-key", "header.value"],
    ["k", "password", "v"],
    ["env_name", "API_TOKEN", "env_value"],
  ];

  for (const [nameKey, name, valueKey] of pairs) {
    const items = [
      { key: valueKey, value: { stringValue: "hunter2" } },
      { key: nameKey, value: { stringValue: name } },
    ];

    expect(attributes(items), nameKey).toEqual({ [valueKey]: "[redacted]", [nameKey]: name });
  }
});

test("attributes keep a value whose own name is harmless", () => {
  const items = [
    { key: "request.header.name", value: { stringValue: "x-api-key" } },
    { key: "response.header.value", value: { stringValue: "json" } },
    { key: "k", value: { stringValue: "page" } },
    { key: "v", value: { stringValue: "2" } },
    { key: "name", value: { stringValue: "session" } },
  ];

  expect(attributes(items)).toEqual({
    "request.header.name": "x-api-key",
    "response.header.value": "json",
    k: "page",
    v: "2",
    name: "session",
  });
});
