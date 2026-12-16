import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { unquotePath } from "./quotePath.ts";

const ESCAPES = new Map<number, string>([
  [0x07, "\\a"],
  [0x08, "\\b"],
  [0x09, "\\t"],
  [0x0a, "\\n"],
  [0x0b, "\\v"],
  [0x0c, "\\f"],
  [0x0d, "\\r"],
  [0x22, '\\"'],
  [0x5c, "\\\\"],
]);

/** Independent oracle matching git's quote_c_style_counted (core.quotePath=true). */
const gitQuotePath = (path: string): string => {
  const bytes = new TextEncoder().encode(path);
  let needsQuote = false;

  for (const byte of bytes) {
    if (byte < 0x20 || byte >= 0x7f || byte === 0x22 || byte === 0x5c) {
      needsQuote = true;
      break;
    }
  }

  if (!needsQuote) return path;
  let out = '"';

  for (const byte of bytes) {
    const escaped = ESCAPES.get(byte);

    if (escaped !== undefined) out += escaped;
    else if (byte < 0x20 || byte >= 0x7f) out += `\\${byte.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(byte);
  }

  return `${out}"`;
};

const commonChar = gen.constantFrom(
  "a",
  "z",
  "0",
  "7",
  " ",
  "/",
  ".",
  '"',
  "\\",
  "\t",
  "\n",
  "\x01",
  "\x7f",
  "é",
  "中",
  "😀"
);

const controlChar = gen.constantFrom("\x07", "\x08", "\v", "\f", "\r");

const pathGen = gen
  .array(gen.oneOf(commonChar, controlChar), { minLength: 1, maxLength: 10 })
  .map((chars) => chars.join(""));

propTest(
  "unquotePath round-trips git C-quoted paths",
  property(pathGen, (path) => {
    expect(unquotePath(gitQuotePath(path)), "quotePath-roundtrip").toBe(path);
  })
);

// Formerly missing escapes (ENG-1450): every one git's quote_c_style writes.
test.each(["\x07", "\x08", "\t", "\n", "\v", "\f", "\r", '"', "\\"])(
  "unquotePath decodes git's escape for %p",
  (char) => {
    expect(unquotePath(gitQuotePath(`a${char}b`))).toBe(`a${char}b`);
  }
);

/** git with core.quotePath=false: only `"`, `\\` and control bytes are escaped, UTF-8 stays as is. */
const gitQuotePathLiteral = (path: string): string => {
  const plain = Array.from(path).every((char) => {
    const code = char.codePointAt(0)!;

    return code >= 0x20 && code !== 0x7f && char !== '"' && char !== "\\";
  });

  if (plain) return path;
  let out = '"';

  for (const char of path) {
    const code = char.codePointAt(0)!;
    const escaped = ESCAPES.get(code);

    if (escaped !== undefined) out += escaped;
    else if (code < 0x20 || code === 0x7f) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += char;
  }

  return `${out}"`;
};

const wideChar = gen.constantFrom("a", " ", '"', "\\", "\t", "é", "😀", "𝄞", "\u{10FFFF}");

const widePath = gen
  .array(wideChar, { minLength: 1, maxLength: 10 })
  .map((chars) => chars.join(""));

propTest(
  "unquotePath keeps literal non-BMP characters git leaves unescaped (core.quotePath=false)",
  property(widePath, (path) => {
    expect(unquotePath(gitQuotePathLiteral(path)), "quotePath-literal-roundtrip").toBe(path);
  })
);
