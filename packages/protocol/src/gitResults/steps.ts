/**
 * The commands a shell command runs, in order and with how each joins the last, marking the git
 * steps: `git commit`, `git push` and `gh pr create`, through `sh -c` wrappers (Codex's
 * `/bin/zsh -lc '…'`), env assignments, runners' `--` and `cd … &&` chains.
 */
import { type Joint, type Statement, statements, type Word } from "./shell.ts";

/** `quiet`: run with `-q` (or `--porcelain`), so a success prints nothing to show. */
export type GitStep =
  | { readonly kind: "commit"; readonly quiet: boolean }
  /** `remote`: the remote named on the command line; null when none was. */
  | { readonly kind: "push"; readonly remote: string | null; readonly quiet: boolean }
  /**
   * `title`: from `--title`/`-t`; null when the command doesn't give it literally.
   * `repo`: from `--repo`/`-R`, as written.
   */
  | { readonly kind: "pr"; readonly title: string | null; readonly repo: string | null };

/** One command of the script: its git step, if it is one, and how it joins the command before. */
export interface Link {
  readonly step: GitStep | null;
  readonly joint: Joint;
  /** False for commands that print nothing worth attributing (`cd`, `git add`, a quiet step). */
  readonly prints: boolean;
  /** True for `tail`, `head`, `tee` or `cat` with no file: a pipe stage that passes its input on. */
  readonly passThrough: boolean;
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

const WRAPPERS = new Set(["env", "command", "exec", "nohup", "time"]);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Starts like `/bin/zsh -lc`, so a long command of another kind is never scanned. */
const SHELL_CALL = /^\s*\S*sh\s+-/;

const SCRIPT_FLAG = /^-[a-z]*c[a-z]*$/;

/** git's global options that take the next word as their value. */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

/** `git push` options that take the next word as their value. */
const PUSH_VALUE_OPTIONS = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"]);

const MAX_DEPTH = 3;

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The words after env assignments and wrappers such as `env`, `nohup` or `timeout 60`. */
const unprefixed = (words: ReadonlyArray<Word>): ReadonlyArray<Word> => {
  let i = 0;

  while (i < words.length) {
    const text = words[i]?.text ?? "";

    if (ASSIGNMENT.test(text) || WRAPPERS.has(text)) i += 1;
    else if (text === "timeout") i += 2;
    else break;
  }

  return words.slice(i);
};

/** A command a runner such as `polaris lease bench -- git push` runs after its `--`. */
const afterDashes = (command: ReadonlyArray<Word>): ReadonlyArray<Word> | null => {
  const program = basename(command[0]?.text ?? "");

  if (program === "git" || program === "gh") return null;
  const dashes = command.findIndex((word) => word.text === "--");

  return dashes === -1 ? null : command.slice(dashes + 1);
};

/**
 * A shell's `-c` script becomes its own commands, so `zsh -lc 'git push'` is a push; so does
 * what a runner runs after `--`.
 */
const unwrapped = (statement: Statement, depth: number): ReadonlyArray<Statement> => {
  const words = unprefixed(statement.words);
  const muted = statement.muted === true;
  const command = { words, joint: statement.joint, muted };
  const program = basename(words[0]?.text ?? "");

  if (depth >= MAX_DEPTH) return [command];

  const inner = SHELLS.has(program) ? null : afterDashes(words);

  if (inner !== null) return unwrapped({ ...command, words: inner }, depth + 1);

  if (!SHELLS.has(program)) return [command];

  const flag = words.findIndex((word, i) => i > 0 && SCRIPT_FLAG.test(word.text));
  const script = flag === -1 ? undefined : words[flag + 1];

  if (script === undefined) return [command];

  return statements(script.text).flatMap((inner, i) =>
    unwrapped(
      {
        ...inner,
        joint: i === 0 ? statement.joint : inner.joint,
        muted: muted || inner.muted === true,
      },
      depth + 1
    )
  );
};

/**
 * The script of a command that is only `<shell> -c <script>` (Codex's `/bin/zsh -lc '…'`), as the
 * shell reads it; null for any other command, or one whose script an expansion would change.
 */
export const shellScript = (command: string): string | null => {
  if (!SHELL_CALL.test(command)) return null;
  const [only, ...rest] = statements(command);

  if (only === undefined || rest.length > 0 || only.muted === true || only.words.length !== 3)
    return null;
  const [shell, flag, script] = only.words;

  return SHELLS.has(basename(shell?.text ?? "")) &&
    SCRIPT_FLAG.test(flag?.text ?? "") &&
    script?.dynamic === false
    ? script.text
    : null;
};

/** The arguments after git's global options: the subcommand first. */
const gitArguments = (words: ReadonlyArray<Word>): ReadonlyArray<Word> => {
  let i = 1;

  while (i < words.length && (words[i]?.text ?? "").startsWith("-"))
    i += GIT_VALUE_OPTIONS.has(words[i]?.text ?? "") ? 2 : 1;

  return words.slice(i);
};

const positionals = (
  args: ReadonlyArray<Word>,
  valued: ReadonlySet<string>
): ReadonlyArray<Word> => {
  const found: Array<Word> = [];
  let skip = false;

  for (const [i, word] of args.entries()) {
    if (word.text === "--" && !skip) return [...found, ...args.slice(i + 1)];

    if (skip) skip = false;
    else if (word.text.startsWith("-") && word.text !== "-") skip = valued.has(word.text);
    else found.push(word);
  }

  return found;
};

const has = (args: ReadonlyArray<Word>, ...flags: ReadonlyArray<string>) =>
  args.some((word) => flags.includes(word.text));

/** `-q`, `--quiet`, or `-q` among bundled short flags such as `-qam`. */
const quiet = (args: ReadonlyArray<Word>) =>
  args.some((word) => word.text === "--quiet" || /^-[a-pr-zA-Z]*q[a-zA-Z]*$/.test(word.text));

const pushStep = (args: ReadonlyArray<Word>): GitStep | null => {
  if (has(args, "-n", "--dry-run")) return null;
  const remote = positionals(args, PUSH_VALUE_OPTIONS)[0];

  return {
    kind: "push",
    remote: remote === undefined || remote.dynamic ? null : remote.text,
    quiet: quiet(args) || has(args, "--porcelain"),
  };
};

const gitStep = (words: ReadonlyArray<Word>): GitStep | null => {
  const [subcommand, ...args] = gitArguments(words);

  if (subcommand?.text === "commit")
    return has(args, "--dry-run") ? null : { kind: "commit", quiet: quiet(args) };

  return subcommand?.text === "push" ? pushStep(args) : null;
};

/** `--title X`, `--title=X`, `-t X`; null for none, or one an expansion writes. */
const titleOf = (args: ReadonlyArray<Word>): string | null => {
  for (const [i, word] of args.entries()) {
    const value = word.text.startsWith("--title=") ? word : null;
    const next = word.text === "--title" || word.text === "-t" ? args[i + 1] : undefined;
    const title = value === null ? next : { ...value, text: value.text.slice("--title=".length) };

    if (title !== undefined) return title.dynamic || title.text.trim() === "" ? null : title.text;
  }

  return null;
};

/** `--repo X`, `--repo=X`, `-R X`; null for none, or one an expansion writes. */
const repoOf = (args: ReadonlyArray<Word>): string | null => {
  for (const [i, word] of args.entries()) {
    if (word.text.startsWith("--repo=")) return word.dynamic ? null : word.text.slice(7);

    const next = word.text === "--repo" || word.text === "-R" ? args[i + 1] : undefined;

    if (next !== undefined) return next.dynamic ? null : next.text;
  }

  return null;
};

const ghStep = (words: ReadonlyArray<Word>): GitStep | null => {
  const [, group, action, ...args] = words;

  if (group?.text !== "pr" || action?.text !== "create" || has(args, "--dry-run")) return null;

  return { kind: "pr", title: titleOf(args), repo: repoOf(args) };
};

const stepOf = (words: ReadonlyArray<Word>): GitStep | null => {
  const program = basename(words[0]?.text ?? "");

  if (program === "git") return gitStep(words);

  return program === "gh" ? ghStep(words) : null;
};

/** Commands that print nothing a git step's result could be confused with. */
const SILENT = new Set(["cd", "pushd", "popd", "export", "set", "unset", "true", "false", ":"]);

const SILENT_GIT = new Set(["add", "config"]);

/** git subcommands that print nothing when run with `-q`. */
const QUIETENED_GIT = new Set(["switch", "checkout", "fetch", "pull"]);

const printsOf = (words: ReadonlyArray<Word>, step: GitStep | null): boolean => {
  const program = basename(words[0]?.text ?? "");

  if (step !== null) return !("quiet" in step && step.quiet);

  if (program === "git") {
    const [subcommand, ...args] = gitArguments(words);
    const name = subcommand?.text ?? "";

    return !(SILENT_GIT.has(name) || (QUIETENED_GIT.has(name) && quiet(args)));
  }

  return !SILENT.has(program) && !["sleep", "mkdir", "touch", "wait"].includes(program);
};

const FILTERS = new Set(["tail", "head", "tee", "cat"]);

/** Options of `tail` and `head` that take the next word as their value. */
const VALUED = new Set(["-n", "-c", "--lines", "--bytes"]);

const passThroughOf = (words: ReadonlyArray<Word>): boolean => {
  if (!FILTERS.has(basename(words[0]?.text ?? ""))) return false;

  const args = words.slice(1);

  return args.every((word, i) => word.text.startsWith("-") || VALUED.has(args[i - 1]?.text ?? ""));
};

/** `set -e`, `set -eu`, `set -o errexit`: a failure from here on ends the script. */
const errexit = (words: ReadonlyArray<Word>) =>
  words[0]?.text === "set" &&
  words.some((word, i) => /^-[a-z]*e[a-z]*$/.test(word.text) || (i > 0 && word.text === "errexit"));

/** The commands of `command`, in the order they run, each with its git step if it is one. */
export const gitFlow = (command: string): ReadonlyArray<Link> => {
  let stopOnFailure = false;

  return statements(command)
    .flatMap((statement) => unwrapped(statement, 0))
    .map(({ words, joint, muted }) => {
      const step = stepOf(words);

      const link: Link = {
        step,
        joint: stopOnFailure && joint === "next" ? "and" : joint,
        prints: muted !== true && printsOf(words, step),
        passThrough: passThroughOf(words),
      };

      if (errexit(words)) stopOnFailure = true;

      return link;
    });
};
