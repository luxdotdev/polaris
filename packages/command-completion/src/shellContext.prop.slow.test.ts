import { expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { complete } from "./complete.ts";
import { createSpecRegistry } from "./registry.ts";

const HOSTILE = [
  'x";mark;"',
  "`mark`",
  "$(mark)",
  "x;mark",
  "x'`mark`'",
  'x"`mark`"',
  "x\\`mark\\`",
];

const registry = createSpecRegistry();

registry.register("ref", {
  name: "ref",
  args: { isVariadic: true, generators: { script: ["refs"] } },
});

const suggest = (line: string) =>
  complete(line, line.length, {
    cwd: "/workspace",
    registry,
    runGenerator: async () => ({
      stdout: HOSTILE.join("\n"),
      exitCode: 0,
      truncated: false,
      cached: false,
    }),
  });

/** What could follow the accepted value: whichever quotes the shell has open, one of these ends them. */
const ENDINGS = [
  '`")"',
  "",
  "'",
  '"',
  "`",
  "'`",
  '"`',
  ")",
  '")',
  '`"',
  "'\n",
  '"\n',
  "\n`",
  "]",
  "']",
  '"]',
];

const installed = (path: string | null, ...flags: ReadonlyArray<string>) =>
  process.platform !== "win32" && path !== null && existsSync(path) ? [[path, ...flags]] : [];

/** Interactive zsh has no comments, and interactive bash has them, so zsh is read both ways. */
const shells = [
  ...installed(Bun.which("bash"), "--norc", "--noprofile", "-c"),
  ...installed("/bin/bash", "--norc", "--noprofile", "-c"),
  ...installed(Bun.which("zsh"), "-f", "-c"),
  ...installed(Bun.which("zsh"), "-f", "-o", "no_interactive_comments", "-i", "-c"),
];

const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** The accepted lines that ran `mark`, the command only the hostile values name. */
const ranIn = async (
  root: string,
  shell: ReadonlyArray<string>,
  index: number,
  lines: ReadonlyArray<string>
) => {
  const out = join(root, `ran-${index}`);
  writeFileSync(out, "");

  const script = [
    `mark() { echo "$CASE" >>${quoted(out)}; }`,
    "ref() { :; }",
    "x() { :; }",
    ...lines.map((line, index) => `CASE=${index}; (eval ${quoted(line)}) </dev/null`),
  ].join("\n");

  await Bun.spawn([...shell, script], {
    cwd: root,
    env: { PATH: "/nonexistent", LC_ALL: "C", HOME: root },
    stdout: "ignore",
    stderr: "ignore",
  }).exited;

  return readFileSync(out, "utf8")
    .split("\n")
    .filter((index) => index !== "")
    .map((index) => ({ shell: shell.join(" "), line: lines[Number(index)] }));
};

const ran = async (root: string, lines: ReadonlyArray<string>) =>
  (await Promise.all(shells.map((shell, index) => ranIn(root, shell, index, lines)))).flat();

const piece = gen.constantFrom(
  "x",
  " ",
  " ",
  "'",
  '"',
  "`",
  "\\",
  "$'",
  "$$",
  "$",
  "#",
  " #",
  "\n",
  ";",
  "(",
  ")",
  "$(",
  "$((",
  "$[ ",
  "$x[ ",
  "; x[ ",
  "]",
  "${x}",
  "${x#",
  "}",
  "<<x\n",
  " | x ",
  "\\'",
  "$'x\\'x'",
  "$'\\'`' ",
  " # `\n",
  " # x's\n",
  "`x`",
  '"x"',
  '"$(echo "x ',
  " case x in x) "
);

propTest(
  "a value offered after any quoting, comment or substitution never runs in a real shell",
  { maxRuns: 120, timeout: 120_000 },
  property(
    gen.record({
      before: gen.array(piece, { maxLength: 5 }).map((parts) => parts.join("")),
      opening: gen.constantFrom("", "'", '"', "x"),
      at: gen.constantFrom("; ref ", "\nref ", " `ref ", "$(ref ", ";ref x "),
    }),
    async ({ before, opening, at }) => {
      const line = `echo ${before}${at}${opening}`;
      const offered = await suggest(line);

      const lines = offered.flatMap(({ insertValue, replaceStart }) =>
        ENDINGS.map((ending) => `${line.slice(0, replaceStart)}${insertValue}${ending}`)
      );

      if (lines.length === 0) return;
      const root = mkdtempSync(join(tmpdir(), "polaris-shell-context-"));

      try {
        expect(await ran(root, lines)).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  )
);
