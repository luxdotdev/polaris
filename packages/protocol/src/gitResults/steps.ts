/**
 * The git steps a shell command runs, in order: `git commit`, `git push` and `gh pr create`,
 * through `sh -c` wrappers (Codex's `/bin/zsh -lc '…'`), env assignments and `cd … &&` chains.
 */
import { simpleCommands, type Word } from "./shell.ts";

export type GitStep =
  | { readonly kind: "commit" }
  /** `remote`: the remote named on the command line; null when none was. */
  | { readonly kind: "push"; readonly remote: string | null }
  /** `title`: from `--title`/`-t`; null when the command doesn't give it literally. */
  | { readonly kind: "pr"; readonly title: string | null };

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

const WRAPPERS = new Set(["env", "command", "exec", "nohup", "time"]);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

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
const unwrapped = (
  words: ReadonlyArray<Word>,
  depth: number
): ReadonlyArray<ReadonlyArray<Word>> => {
  const command = unprefixed(words);
  const program = basename(command[0]?.text ?? "");

  if (depth >= MAX_DEPTH) return [command];

  const inner = SHELLS.has(program) ? null : afterDashes(command);

  if (inner !== null) return unwrapped(inner, depth + 1);

  if (!SHELLS.has(program)) return [command];

  const flag = command.findIndex((word, i) => i > 0 && SCRIPT_FLAG.test(word.text));
  const script = flag === -1 ? undefined : command[flag + 1];

  if (script === undefined) return [command];

  return simpleCommands(script.text).flatMap((inner) => unwrapped(inner, depth + 1));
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

const pushStep = (args: ReadonlyArray<Word>): GitStep | null => {
  if (has(args, "-n", "--dry-run")) return null;
  const remote = positionals(args, PUSH_VALUE_OPTIONS)[0];

  return { kind: "push", remote: remote === undefined || remote.dynamic ? null : remote.text };
};

const gitStep = (words: ReadonlyArray<Word>): GitStep | null => {
  const [subcommand, ...args] = gitArguments(words);

  if (subcommand?.text === "commit") return has(args, "--dry-run") ? null : { kind: "commit" };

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

const ghStep = (words: ReadonlyArray<Word>): GitStep | null => {
  const [, group, action, ...args] = words;

  if (group?.text !== "pr" || action?.text !== "create" || has(args, "--dry-run")) return null;

  return { kind: "pr", title: titleOf(args) };
};

const stepOf = (words: ReadonlyArray<Word>): GitStep | null => {
  const program = basename(words[0]?.text ?? "");

  if (program === "git") return gitStep(words);

  return program === "gh" ? ghStep(words) : null;
};

/** The git steps of `command`, in the order they run. */
export const gitSteps = (command: string): ReadonlyArray<GitStep> =>
  simpleCommands(command)
    .flatMap((words) => unwrapped(words, 0))
    .flatMap((words) => {
      const step = stepOf(words);

      return step === null ? [] : [step];
    });
