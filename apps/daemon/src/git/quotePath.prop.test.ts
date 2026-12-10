import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { unquotePath as diffUnquotePath } from "./diffIndex.ts";
import { unquotePath as gitUnquotePath } from "./quotePath.ts";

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

const quotePathSafeChar = gen.oneOf(commonChar, gen.constantFrom("\x07", "\x08"));

const commonPath = gen
  .array(commonChar, { minLength: 1, maxLength: 10 })
  .map((chars) => chars.join(""));

const quotePathSafe = gen
  .array(quotePathSafeChar, { minLength: 1, maxLength: 10 })
  .map((chars) => chars.join(""));

// Excludes \v, \f, \r (pinned below in known bug: quotePath-missing-vfr-escapes).
propTest(
  "quotePath.unquotePath round-trips git C-quoted paths",
  property(quotePathSafe, (path) => {
    const quoted = gitQuotePath(path);
    expect(gitUnquotePath(quoted), "quotePath-roundtrip").toBe(path);
  })
);

// Excludes \a, \b, \v, \f, \r (pinned in the known-bug failing tests below).
propTest(
  "diffIndex.unquotePath round-trips git C-quoted paths",
  property(commonPath, (path) => {
    const quoted = gitQuotePath(path);
    expect(diffUnquotePath(quoted), "diffIndex-roundtrip").toBe(path);
  })
);

// Excludes \a, \b where the two implementations disagree (pinned below).
propTest(
  "both unquotePath implementations agree on git-quoted paths",
  property(commonPath, (path) => {
    const quoted = gitQuotePath(path);
    expect(diffUnquotePath(quoted), "unquoters-agree").toBe(gitUnquotePath(quoted));
  })
);

test.failing("known bug: quotePath-missing-vfr-escapes", () => {
  for (const ch of ["\r", "\v", "\f"]) {
    const quoted = gitQuotePath(ch);
    expect(gitUnquotePath(quoted), "quotePath-vfr").toBe(ch);
  }
});

test.failing("known bug: diffIndex-missing-vfr-escapes", () => {
  for (const ch of ["\r", "\v", "\f"]) {
    const quoted = gitQuotePath(ch);
    expect(diffUnquotePath(quoted), "diffIndex-vfr").toBe(ch);
  }
});

test.failing("known bug: unquotePath-copies-disagree-ab", () => {
  for (const ch of ["\x07", "\x08"]) {
    const quoted = gitQuotePath(ch);
    expect(diffUnquotePath(quoted), "unquoters-agree-ab").toBe(gitUnquotePath(quoted));
  }
});
