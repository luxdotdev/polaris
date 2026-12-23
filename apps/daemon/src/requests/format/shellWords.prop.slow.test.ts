import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { shellWords } from "./shellWords.ts";

const bash = (script: string) => {
  // A UTF-8 locale, as a pasting user's shell has; in C bash writes `\u` escapes as text.
  // The script goes on stdin: Windows re-quotes argv, which mangles `\'`.
  const proc = Bun.spawnSync(["bash", "-s"], {
    env: { ...process.env, LC_ALL: "C.UTF-8" },
    stdin: Buffer.from(script),
    stdout: "pipe",
    stderr: "pipe",
  });

  if (proc.exitCode !== 0)
    throw new Error(`bash failed (${proc.exitCode}): ${proc.stderr.toString("utf8")}`);

  return proc.stdout.toString("utf8");
};

/** Ask real bash to split a literal command line; the count comes first, so no words is `[]`. */
const bashSplit = (command: string): string[] => {
  const [count, ...words] = bash(`set -- ${command}\nprintf '%s\\0' "$#" "$@"`).split("\0");

  return words.slice(0, Number(count));
};

/** bash before 4.3 (macOS's /bin/bash 3.2) keeps a non-scalar `\u`/`\U` literal and reads `\c?` as 0x1f. */
const modernBash = (() => {
  const [major = 0, minor = 0] = bash('printf "%s %s" "${BASH_VERSINFO[0]}" "${BASH_VERSINFO[1]}"')
    .split(" ")
    .map(Number);

  return major > 4 || (major === 4 && minor >= 3);
})();

const plainAtom = gen
  .array(gen.constantFrom("a", "b", "1", "-", "_", "/", ":", ".", "=", "%", "+", "\\\n"), {
    minLength: 1,
    maxLength: 5,
  })
  .map((cs) => cs.join(""));

const singleQuoted = gen
  .array(gen.constantFrom("a", "b", " ", "\t", "\n", '"', "$", ":", "=", "&", "?", "\\", "\\\n"), {
    minLength: 0,
    maxLength: 6,
  })
  .map((cs) => `'${cs.join("")}'`);

// Without `$` or a backtick, which bash would expand.
const doubleQuoted = gen
  .array(gen.constantFrom("a", "b", " ", "\t", "'", '\\"', "\\\\", ":", "=", "&", "\\\n", "\\a"), {
    minLength: 0,
    maxLength: 6,
  })
  .map((cs) => `"${cs.join("")}"`);

// No escape that makes a NUL byte: bash's argv can't carry one.
const ANSI_PARTS = [
  "a",
  "b",
  " ",
  "\\n",
  "\\t",
  "\\r",
  "\\'",
  '\\"',
  "\\\\",
  "\\a",
  "\\b",
  "\\e",
  "\\f",
  "\\v",
  "\\?",
  "\\q",
  "\\x41",
  "\\x4",
  "\\xc3\\xa9",
  "\\x",
  "\\101",
  "\\7",
  "\\cA",
  "\\\n",
  "😀",
  "\uFEFF",
  "\\xef\\xbb\\xbf",
  "\\xf0\\x9f\\x98\\x80",
];

const MODERN_PARTS = ["\\u0042", "\\u", "\\U0001F600", "\\uD800", "\\uDFFF", "\\U110000", "\\c?"];

const ansiQuoted = gen
  .array(gen.constantFrom(...ANSI_PARTS, ...(modernBash ? MODERN_PARTS : [])), {
    minLength: 0,
    maxLength: 5,
  })
  .map((cs) => `$'${cs.join("")}'`);

const token = gen
  .array(gen.oneOf(plainAtom, singleQuoted, doubleQuoted, ansiQuoted), {
    minLength: 1,
    maxLength: 3,
  })
  .map((parts) => parts.join(""));

const line = gen
  .array(token, { minLength: 1, maxLength: 4 })
  .map((tokens) => tokens.join(" "))
  .map((text) => (text.trim() === "" ? "x" : text));

propTest(
  "shellWords matches bash on quoted, ANSI-C and continued words",
  { maxRuns: 40, timeout: 60_000 },
  property(line, (cmd) => {
    expect(shellWords(cmd), "matches-bash-oracle").toEqual(bashSplit(cmd));
  })
);

// Outside a UTF-8 locale bash writes `\u` escapes as text: all of them on Linux and Git bash, non-scalars on macOS.
test.skipIf(!modernBash)("the oracle's bash runs in a UTF-8 locale", () => {
  expect(bashSplit("$'\\U0001F600' $'\\U110000'")).toEqual(["😀", "\uFFFD".repeat(4)]);
});

test("the oracle reads no words as none, and an empty word as one", () => {
  expect(bashSplit("\\\n")).toEqual([]);
  expect(bashSplit("''")).toEqual([""]);
});

// Formerly pinned as known bugs (ENG-1448).
test.each([
  "foo\\\nbar",
  "foo \\\n  bar",
  '"foo\\\nbar"',
  "'foo\\\nbar'",
  "$'\\x41B'",
  "$'\\xc3\\xa9'",
  "$'\\101\\1012'",
  "$'a\\cAb'",
  "$'\\e\\q\\x\\xg'",
  "$'😀a𝄞'",
  "$'\uFEFFa'",
  "$'\\xef\\xbb\\xbfa'",
])("shellWords splits %p as bash does", (cmd) => {
  expect(shellWords(cmd)).toEqual(bashSplit(cmd));
});

test
  .skipIf(!modernBash)
  .each([
    "$'\\u0042x'",
    "$'\\U0001F600'",
    "$'\\u\\uD800'",
    "$'\\c?'",
    "$'\\uDFFFa'",
    "$'\\U110000'",
    "$'\\U3FFFFFF'",
    "$'\\U7FFFFFFF'",
    "$'a\\U80000000b'",
  ])("shellWords splits %p as bash 4.3+ does", (cmd) => {
  expect(shellWords(cmd)).toEqual(bashSplit(cmd));
});
