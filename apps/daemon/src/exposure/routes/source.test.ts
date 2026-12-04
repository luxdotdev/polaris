import { expect, test } from "bun:test";
import { decodeLiteral } from "./source.ts";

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
