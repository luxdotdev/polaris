/** Where a shell command ran, as far as its text says: Harnesses record only where it started. */
import { isAbsolute, resolve } from "node:path";

/**
 * `cd` or `pushd` where a command begins, with the quote it stands right after and its directory
 * when that is plain text. A newline begins a command itself, so the blanks before `cd` exclude it.
 */
const CHANGES_DIRECTORY =
  /(?:^|[\n;&|({]|\b(?:then|do|else)\s|(["'`]))[^\S\n]*\\?(?:cd|pushd)(?=[\s;&|()<>"'`]|$)[ \t]*(?:--[ \t]+)?(?:("[^"$`\\]*"|'[^']*'|[^\s"'$`\\;&|<>(){}*?~]+)(?=[\s;&|)]|$))?/g;

const LEADS = /^\s*(?:cd|pushd)\s/;

/** Past this many a command counts as unclear: each directory is kept, and later resolved on disk. */
const MAX_CHANGES = 32;

const LINE_CONTINUATION = /\\\r?\n/g;

/** What ends a simple command, or a word of one. */
const WORDS = /[;&|()\n]|[^\s;&|()]+/g;

const ENDS_COMMAND = /^[;&|()\n]$/;

const QUOTING = /["'`\\]/g;

/** `env -C`, in a cluster too, `--chdir` and its short forms, and `-S`, whose text may hold either. */
const ENV_MOVES = /^-(?:[^-=]*[CS]|-[cs])/;

/** `env` options whose value is the next word. */
const ENV_TAKES_VALUE = /^-(?:[^-=]*[uaPLU]|-unset|-argv0)$/;

/** Whether an `env` in `command` may start its command in another directory. */
const envMoves = (command: string): boolean => {
  if (!command.includes("env")) return false;
  let options = false;
  let value = false;

  for (const [raw] of command.replace(LINE_CONTINUATION, " ").matchAll(WORDS)) {
    const word = raw.replace(QUOTING, "");

    if (ENDS_COMMAND.test(raw)) options = false;
    else if (word === "env" || word.endsWith("/env")) {
      options = true;
      value = false;
    } else if (options && value) value = false;
    else if (options && ENV_MOVES.test(word)) return true;
    else if (options) {
      value = ENV_TAKES_VALUE.test(word);
      options = word.startsWith("-");
    }
  }

  return false;
};

const unquoted = (text: string) => (/^["']/.test(text) ? text.slice(1, -1) : text);

/**
 * The directories a command started in `cwd` worked in, in order; null when its text doesn't say
 * (`cd "$DIR"`, `cd -`, `sh -c 'cd …'` in a longer command, `env -C`). A command that opens with
 * `cd` never worked in `cwd` itself.
 */
export const commandDirectories = (command: string, cwd: string): ReadonlyArray<string> | null => {
  if (!isAbsolute(cwd)) return null;
  const directories: Array<string> = [];
  let current = cwd;

  for (const [, quote, target] of command.matchAll(CHANGES_DIRECTORY)) {
    if (quote !== undefined || target === undefined || target === "-") return null;

    if (directories.length === MAX_CHANGES) return null;
    current = resolve(current, unquoted(target));
    directories.push(current);
  }

  if (envMoves(command)) return null;

  return LEADS.test(command) && directories.length > 0 ? directories : [cwd, ...directories];
};
