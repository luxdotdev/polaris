import { posix, win32 } from "node:path";
import { Predicate } from "effect";
import { resolveHostPath } from "../../files/fs.ts";
import type { childEnv } from "../../service/childEnv.ts";
import { programIn } from "../shell.ts";

type Script = string | ReadonlyArray<string>;

/** More words than this aren't looked up: each one costs filesystem calls. */
const MAX_WORDS = 512;

const SHELL = /^(?:sh|bash|zsh|fish|dash|ksh|csh|tcsh|cmd|powershell|pwsh)(?:\.exe)?$/i;

/** One shell word whose text is fixed: no escapes, expansions or globs outside single quotes. */
const PLAIN_WORD =
  /(?:[\p{L}\p{N}_./:@%+,=-]|'[^']*'|"[^"$`\\]*")+|~(?=\/|\s|$)[\p{L}\p{N}_./-]*/uy;

const OPERATORS = /[\s|;&<>()]+/y;

/** Commands that change what a later word names, or that run text built from their words. */
const REDIRECTING = new Set(["cd", "pushd", "popd", "chdir", "eval"]);

/** The words of shell text, or null when only the shell can tell what they will be. */
const shellWords = (text: string): ReadonlyArray<string> | null => {
  const words: Array<string> = [];

  for (let at = 0; at < text.length;) {
    OPERATORS.lastIndex = at;
    PLAIN_WORD.lastIndex = at;
    const gap = OPERATORS.exec(text)?.[0];
    const word = gap === undefined ? PLAIN_WORD.exec(text)?.[0] : undefined;

    if (word !== undefined) words.push(word.replaceAll(/['"]/g, ""));
    const step = gap ?? word;

    if (step === undefined) return null;
    at += step.length;
  }

  return words.some((word) => REDIRECTING.has(word)) ? null : words;
};

/** A guess at the words in a program's own code, and the path in `--dir=path` or `a:b`. */
const looseWords = (text: string) => text.split(/[\s'"`;|&()<>{}$=:,]+/);

const isBare = (word: string) => !/[\\/]/.test(word);

/** Adds the words of each argument as a shell reads it; false when they can't be known. */
const addShellWords = (args: ReadonlyArray<string>, words: Set<string>): boolean => {
  for (const arg of args) {
    const parsed = shellWords(arg);

    if (parsed === null) return false;

    for (const word of parsed) words.add(word);
  }

  return true;
};

/**
 * The paths a script may run or read: each argument and shell word taken as a path from `cwd`,
 * with its `..` kept for the kernel to follow, and as a program on PATH. Null when the script is
 * shell text whose words can't be known before it runs, or has too many of them.
 */
export const namedPaths = (
  script: Script,
  cwd: string,
  env: ReturnType<typeof childEnv>,
  windows = process.platform === "win32"
): ReadonlyArray<string> | null => {
  const args = Predicate.isString(script) ? [script] : script;
  const words = new Set(args.flatMap((arg) => [arg, ...looseWords(arg)]));

  const isShell = Predicate.isString(script) || args.some((arg) => SHELL.test(win32.basename(arg)));

  if (isShell && (windows || !addShellWords(args, words))) return null;
  words.delete("");

  if (words.size > MAX_WORDS) return null;
  const { isAbsolute, sep } = windows ? win32 : posix;
  const paths = new Set<string>();

  for (const word of words) {
    const path = /^~(?:\/|$)/.test(word) ? resolveHostPath(word) : word;
    paths.add(isAbsolute(path) ? path : `${cwd}${sep}${path}`);
    const program = isBare(word) ? programIn(cwd, word, env) : null;

    if (program !== null) paths.add(program);
  }

  return [...paths];
};
