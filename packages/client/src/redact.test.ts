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

const repeated = (unit: string): string => unit.repeat(Math.ceil(megabyte / unit.length));

// Each shape restarted a scan to the end of the line per match before ENG-1443.
test.each([
  ["quoted Authorization headers", repeated('"Authorization: x ')],
  ["unclosed sensitive XML tags", repeated("<password>")],
  ["a run of unicode escapes", repeated("\\u0070")],
  ["escaped JSON keys", repeated('\\"password\\":\\"a\\" ')],
  ["empty YAML values", repeated("password:\n")],
  ["unterminated PEM blocks", repeated("-----BEGIN PRIVATE KEY-----\n")],
  ["scheme-relative userinfo", repeated("//a:")],
  ["URL matrix parameters", `https://x/${repeated(";a")}`],
])("redactText stays linear on %s", (_label, input) => {
  const start = performance.now();
  redactText(input);
  expect(performance.now() - start).toBeLessThan(1000);
});
