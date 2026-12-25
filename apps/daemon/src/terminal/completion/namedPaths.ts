import { posix, win32 } from "node:path";
import { Predicate } from "effect";
import { resolveHostPath } from "../../files/fs.ts";
import type { childEnv } from "../../service/childEnv.ts";
import { programIn } from "../shell.ts";

type Script = string | ReadonlyArray<string>;

/** More words than this aren't looked up: each one costs filesystem calls. */
const MAX_WORDS = 512;

const SHELL = /^(?:sh|bash|zsh|fish|dash|ksh|csh|tcsh|cmd|powershell|pwsh)(?:\.exe)?$/i;

/**
 * Options that run a program elsewhere (`env -C`, `--chdir`, `--cwd`, `--directory`) or split an
 * argument again (`env -S`), alone, clustered or shortened.
 */
const REWRITES = /^(?:-[A-Za-z0-9]*[CS]|--(?:[cds](?:=|$)|ch|cw|dir|sp))/;

/** A path joined to a short option, as in `make -fdir/Makefile`: where the option ends is a guess. */
const ATTACHED_PATH = /^-[^-].*[\\/]/;

/** Every value a cluster of short options may end with, such as the file in `-kffile`. */
const attachedValues = (word: string) =>
  /^-[^-]./.test(word)
    ? Array.from({ length: Math.min(word.length - 2, MAX_WORDS + 1) }, (_, n) => word.slice(n + 2))
    : [];

const isShell = (word: string) => SHELL.test(win32.basename(word));

/** A guess at the words in a program's own code, and the path in `--dir=path` or `a:b`. */
const looseWords = (text: string) => text.split(/[\s'"`;|&()<>{}$=:,]+/);

const isBare = (word: string) => !/[\\/]/.test(word);

/**
 * The paths an argv may run or read: each argument and word in it taken as a path from `cwd`, with
 * its `..` kept for the kernel to follow, and as a program on PATH. Null when they can't be known
 * before it runs: shell text, an option that changes how words are read, or too many words.
 */
export const namedPaths = (
  script: Script,
  cwd: string,
  env: ReturnType<typeof childEnv>,
  windows = process.platform === "win32"
): ReadonlyArray<string> | null => {
  if (Predicate.isString(script)) return null;
  const split = script.flatMap((arg) => [arg, ...looseWords(arg)]);
  const words = new Set(split.flatMap((word) => [word, ...attachedValues(word)]));
  words.delete("");

  const unreadable = (word: string) =>
    isShell(word) || REWRITES.test(word) || ATTACHED_PATH.test(word);

  if (words.size > MAX_WORDS || [...words].some(unreadable)) return null;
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
