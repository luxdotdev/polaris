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
