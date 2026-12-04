import { expect, test } from "bun:test";
import { covers, decodeLiteral } from "./source.ts";

test.each([
  ["/team/\\x31", "/team/1"],
  ["/team/\\u0031", "/team/1"],
  ["/team/\\u{31}", "/team/1"],
  ["/report/:id(\\\\d+)", "/report/:id(\\d+)"],
  ["it\\'s", "it's"],
  ["a\\/b", "a/b"],
  ["tab\\there", "tab\there"],
])("%s decodes to %s", (raw, decoded) => {
  expect(decodeLiteral(raw)).toBe(decoded);
});

test.each(["\\1", "\\x3", "\\u12", "\\u{110000}", "\\08"])(
  "%s can't be read exactly, so it's undefined",
  (raw) => {
    expect(decodeLiteral(raw)).toBeUndefined();
  }
);

test.each([
  ["/admin", "/admin/users", true],
  ["/admin/*", "/admin/users", true],
  ["/admin/**", "/admin", true],
  ["/admin*", "/admin/users", true],
  ["/admin/", "/admin/users", true],
  ["*", "/anything", true],
  ["/admin/*", "/administrator", false],
  ["/admin/*x", "/admin/users", false],
])("scope %s covers %s: %s", (prefix, path, expected) => {
  expect(covers(prefix, path)).toBe(expected);
});

test("a mount prefix of many stars and no end is read in one pass", () => {
  const prefix = `/${"*".repeat(200_000)}x`;
  const started = performance.now();

  expect(covers(prefix, "/y")).toBe(false);
  expect(performance.now() - started).toBeLessThan(1_000);
});
