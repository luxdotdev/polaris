import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { shellWords } from "./shellWords.ts";

/** Ask real bash to split a literal shell command line into NUL-delimited words. */
const bashSplit = (command: string): string[] => {
  const proc = Bun.spawnSync(["bash", "-c", `printf '%s\\0' ${command}`], {
    stdout: "pipe",
    stderr: "pipe",
  });

  if (proc.exitCode !== 0)
    throw new Error(`bash failed (${proc.exitCode}): ${proc.stderr.toString("utf8")}`);

  const raw = proc.stdout.toString("utf8");

  return raw === "" ? [] : raw.slice(0, -1).split("\0");
};

const plainAtom = gen
  .array(gen.constantFrom("a", "b", "1", "-", "_", "/", ":", ".", "=", "%", "+"), {
    minLength: 1,
    maxLength: 5,
  })
  .map((cs) => cs.join(""));

// Single-quoted body without `'` or `\\\n` (known bug shellWords-backslash-newline-in-quotes).
const singleQuoted = gen
  .array(gen.constantFrom("a", "b", " ", "\t", "\n", '"', "$", ":", "=", "&", "?"), {
    minLength: 0,
    maxLength: 6,
  })
  .map((cs) => `'${cs.join("")}'`);

// Double-quoted body without `$`, backtick, or `\\\n` (safe literal subset for bash oracle).
const doubleQuoted = gen
  .array(gen.constantFrom("a", "b", " ", "\t", "'", '\\"', "\\\\", ":", "=", "&"), {
    minLength: 0,
    maxLength: 6,
  })
  .map((cs) => `"${cs.join("")}"`);

// ANSI-C quoted subset supported by shellWords (no \xNN, \uNNNN, octal, or \0 which NUL-truncates bash).
const ansiQuoted = gen
  .array(gen.constantFrom("a", "b", " ", "\\n", "\\t", "\\r", "\\'", '\\"', "\\\\"), {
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

const line = gen.array(token, { minLength: 1, maxLength: 4 }).map((tokens) => tokens.join(" "));

propTest(
  "shellWords matches bash on safe quoted and ANSI-C literal words",
  { maxRuns: 40 },
  property(line, (cmd) => {
    expect(shellWords(cmd), "matches-bash-oracle").toEqual(bashSplit(cmd));
  })
);

test.failing("known bug: shellWords-vs-bash-line-continuation-outside-quotes", () => {
  // apps/daemon/src/requests/format/shellWords.ts:83 — replaces \\\n with space instead of empty string.
  const cmd = "foo\\\nbar";

  expect(shellWords(cmd), "matches-bash-line-continuation").toEqual(bashSplit(cmd));
});

test.failing("known bug: shellWords-vs-bash-line-continuation-in-double-quotes", () => {
  // apps/daemon/src/requests/format/shellWords.ts:62-65, 83 — pre-pass turns "\\\n" into " " before double() runs.
  const cmd = '"foo\\\nbar"';

  expect(shellWords(cmd), "matches-bash-double-quote-continuation").toEqual(bashSplit(cmd));
});

test.failing("known bug: shellWords-vs-bash-ansi-c-hex", () => {
  // apps/daemon/src/requests/format/shellWords.ts:3-11, 28-47 — $'\x41' differs from bash ("A").
  const cmd = "$'\\x41\\u0042'";

  expect(shellWords(cmd), "matches-bash-ansi-c-hex").toEqual(bashSplit(cmd));
});
