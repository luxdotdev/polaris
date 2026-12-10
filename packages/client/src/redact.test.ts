import { expect, test } from "bun:test";
import { redactText } from "./redact.ts";

const megabyte = 1024 * 1024;

test.each([
  ["a long non-key", `token${"a".repeat(megabyte)}: `, `token${"a".repeat(megabyte)}: `],
  ["an unterminated quoted value", `password='${"a".repeat(megabyte)}`, "password=[redacted]"],
  [
    "a run of question marks in a URL",
    `https://x/?${"?".repeat(megabyte)}`,
    `https://x/?${"?".repeat(megabyte)}`,
  ],
  ["repeated partial JWTs", "eyJ-".repeat(megabyte / 4), "eyJ-".repeat(megabyte / 4)],
])("redactText handles %s on a 1 MB line in under one second", (_label, input, expected) => {
  const start = performance.now();
  const output = redactText(input);
  expect(performance.now() - start).toBeLessThan(1000);
  expect(output).toBe(expected);
});
