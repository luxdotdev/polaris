/** Where a shell command ran, as far as its text says: Harnesses record only where it started. */
import { isAbsolute, resolve } from "node:path";
import { shellScript, type TurnItem } from "@polaris/protocol";
import { type ShellToken, type ShellWord, shellTokens } from "./commandTokens.ts";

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

/** The words that change a shell's directory, wherever they stand in a text. */
const MOVES = /(?:^|[^\w/-])(?:cd|pushd|popd|chdir)(?![\w-])/;

const ASSIGNS = /^[A-Za-z_]\w*\+?=/;

/** Commands that only read their words: a `cd` in one of these moves nothing. */
const READS_WORDS = /^(?:echo|printf|grep|rg|git commit|bun test)$/;

/** What can give `cd` another meaning, or define a command that the text then runs. */
const REDEFINES = new Set(["alias", "setopt", "unsetopt", "shopt", "emulate", "enable"]);

const PLAIN_SET = /^(?:[-+][aeuxv]*o?|pipefail|errexit|nounset|xtrace)$/;

const UNREAD_KEYWORDS = new Set(["case", "select", "function", "coproc"]);

const CLOSERS: ReadonlyMap<string, string> = new Map([
  ["if", "fi"],
  ["while", "done"],
  ["until", "done"],
  ["for", "done"],
  ["{", "}"],
]);

/** Keywords inside a branch or loop, with the word that closes it. */
const BETWEEN: ReadonlyMap<string, string> = new Map([
  ["then", "fi"],
  ["elif", "fi"],
  ["else", "fi"],
  ["do", "done"],
]);

const CD_OPTIONS = /^-[LPe]+$/;

const CLIMBS = /(?:^|[/\\])\.\.(?:[/\\]|$)/;

/** `a/../b`: whether `a` has to exist, and where its `..` leads, is up to the shell. */
const DETOURS = /(?:^|[/\\])(?!\.{1,2}[/\\])[^/\\]+[/\\]+(?:\.[/\\]+)*\.\.(?:[/\\]|$)/;

/** The shell's own directory at a point of the text. */
interface Place {
  readonly path: string;
  /** False once a `cd` before may or may not have run: only an absolute one settles it again. */
  readonly sure: boolean;
  /** Its path follows symlinks (`cd -P`), so `..` isn't the path's own parent. */
  readonly physical: boolean;
}

/** One `a && b || c` as far as it is read. */
interface List {
  /** The operator before the command being read. */
  joined: string;
  /** Something before in it may have failed. */
  fallible: boolean;
  or: boolean;
  moved: boolean;
  /** One of its `cd`s may not have run, which the commands after the list can't tell. */
  pending: boolean;
}

/** A subshell, branch, loop or group, and what it stands in. */
interface Scope {
  readonly closer: string;
  readonly place: Place;
  readonly list: List;
  readonly branch: boolean;
}

interface Redirect {
  readonly operator: string;
  readonly target: string;
}

const newList = (): List => ({
  joined: "",
  fallible: false,
  or: false,
  moved: false,
  pending: false,
});

const isPipe = (operator: string) => operator === "|" || operator === "|&";

/** A redirect that can't fail, and so can't keep a `cd` from running. */
const isQuiet = ({ operator, target }: Redirect) =>
  (/^>>?$/.test(operator) && target === "/dev/null") ||
  (operator === ">&" && /^[12]$/.test(target));

interface Target {
  readonly path: string;
  readonly physical: boolean;
  /** `-e` is bash's alone: another shell refuses it and stays where it is. */
  readonly refusable: boolean;
}

/** The directory a `cd` or `pushd` names; null when that isn't one plain path. */
const targetOf = ([program, ...words]: ReadonlyArray<ShellWord>): Target | null => {
  const args = words.map(({ text }) => text);
  const isOption = (text: string) => program?.text === "cd" && CD_OPTIONS.test(text);
  const end = args.findIndex((text) => !isOption(text));
  const options = args.slice(0, Math.max(end, 0)).join("");
  const at = args[end] === "--" ? end + 1 : end;
  const word = words[at];

  if (end === -1 || word === undefined || at !== words.length - 1 || !word.plain) return null;
  const physical = options.lastIndexOf("P") > options.lastIndexOf("L");

  if (/^(?:$|[-+])/.test(word.text) || DETOURS.test(word.text)) return null;

  return physical && CLIMBS.test(word.text)
    ? null
    : { path: word.text, physical, refusable: options.includes("e") };
};

/** Whether a command that is no `cd` leaves the shell where it is, as far as its words say. */
const staysPut = (words: ReadonlyArray<ShellWord>, piped: boolean): boolean => {
  const at = words.findIndex(({ text }) => !ASSIGNS.test(text));
  const [program, ...args] = at === -1 ? [] : words.slice(at);
  const assigned = at === -1 ? words : words.slice(0, at);
  const moves = ({ text }: ShellWord) => MOVES.test(text);

  if (assigned.some(moves)) return false;

  if (program === undefined) return true;

  if (program.expands || moves(program) || REDEFINES.has(program.text)) return false;

  if (program.text === "set") return args.every(({ text }) => PLAIN_SET.test(text));
  const naming = args.filter(moves);

  if (naming.length === 0) return true;

  const reads =
    READS_WORDS.test(program.text) || READS_WORDS.test(`${program.text} ${args[0]?.text}`);

  return reads && !piped && !naming.some(({ expands }) => expands);
};

/** Follows the shell's directory through a text; a method that returns false can't say. */
class Walk {
  readonly directories: Array<string> = [];
  /** The text opens with a `cd`, so nothing ran where the shell started. */
  leads = false;
  private readonly scopes: Array<Scope> = [];
  /** From an unknown start nothing is sure, so only a `cd` to a full path settles it. */
  private place: Place;
  private list = newList();
  private branch = false;
  private started = false;
  private words: Array<ShellWord> = [];
  private redirects: Array<Redirect> = [];
  private redirecting: string | null = null;
  /** A subshell or block just closed: only an operator or a redirect can follow it. */
  private closed = false;

  constructor(cwd: string | null) {
    this.place = { path: cwd ?? "", sure: cwd !== null, physical: false };
  }

  read(token: ShellToken): boolean {
    if (token.kind === "word") return this.word(token);

    if (this.redirecting !== null) return false;

    if (token.kind === "operator") return this.operator(token.text);
    this.redirecting = token.text;

    return true;
  }

  finish(): boolean {
    return this.redirecting === null && this.operator("\n") && this.scopes.length === 0;
  }

  private word(word: ShellWord): boolean {
    if (this.redirecting !== null) {
      this.redirects.push({ operator: this.redirecting, target: word.text });
      this.redirecting = null;

      return !MOVES.test(word.text);
    }

    if (this.closed) return false;

    if (this.words.length > 0 || this.redirects.length > 0 || word.quoted) {
      this.words.push(word);

      return true;
    }

    return this.firstWord(word);
  }

  /** The first word of a command, which may be a keyword instead. */
  private firstWord(word: ShellWord): boolean {
    const { text } = word;
    const closer = CLOSERS.get(text);
    const within = BETWEEN.get(text);

    if (UNREAD_KEYWORDS.has(text)) return false;

    if (closer !== undefined) this.open(closer, true);

    if (within !== undefined) return this.scopes.at(-1)?.closer === within;

    if (text === "fi" || text === "done" || text === "}") return this.closeBlock(text);

    if (closer === undefined || text === "for") this.words.push(word);

    return true;
  }

  private open(closer: string, branch: boolean) {
    this.scopes.push({ closer, place: this.place, list: this.list, branch: this.branch });
    this.list = newList();
    this.branch ||= branch;
    this.started = true;
  }

  private close(closer: string): Scope | null {
    const scope = this.scopes.pop();

    if (scope?.closer !== closer) return null;
    this.list = scope.list;
    this.branch = scope.branch;
    this.closed = true;

    return scope;
  }

  /** A block runs in the shell itself, so a `cd` in it leaves the directory unsure after it. */
  private closeBlock(closer: string): boolean {
    return this.close(closer) !== null;
  }

  private operator(operator: string): boolean {
    const empty = this.words.length === 0 && this.redirects.length === 0 && !this.closed;

    if (operator === "(") {
      if (empty) this.open(")", false);

      return empty;
    }

    if (empty) return operator === "\n" || (operator === ")" && this.closeSubshell());
    const last = this.command(operator);

    return last !== null && this.join(operator, last);
  }

  private closeSubshell(): boolean {
    const scope = this.close(")");

    if (scope === null) return false;
    this.place = scope.place;

    return true;
  }

  /** Runs the command just read: whether it may have failed, null when where it leads is unclear. */
  private command(next: string): { readonly fallible: boolean } | null {
    const { words, redirects } = this;
    const first = !this.started;
    this.words = [];
    this.redirects = [];
    this.closed = false;
    this.started = true;
    const piped = isPipe(next) || isPipe(this.list.joined);
    const program = words[0]?.text;

    if (program !== "cd" && program !== "pushd")
      return staysPut(words, piped) ? { fallible: true } : null;
    const target = piped || !redirects.every(isQuiet) ? null : targetOf(words);

    if (target === null || !this.move(target)) return null;
    this.leads ||= first && !target.refusable;

    return { fallible: target.refusable };
  }

  private move({ path, physical, refusable }: Target): boolean {
    const { place, list } = this;
    const settled = !this.branch && !list.or;
    const relative = !isAbsolute(path);

    if (relative && (!place.sure || !settled || (place.physical && CLIMBS.test(path))))
      return false;

    if (this.directories.length === MAX_CHANGES) return false;

    this.place = {
      path: resolve(place.path, path),
      sure: settled,
      physical: physical || (relative && place.physical),
    };
    this.directories.push(this.place.path);
    list.moved = true;
    list.pending ||= list.fallible || refusable;

    return true;
  }

  private join(operator: string, { fallible }: { readonly fallible: boolean }): boolean {
    const { list } = this;

    if (operator === "&&" || operator === "||" || isPipe(operator)) {
      list.joined = operator;
      list.fallible ||= fallible;

      if (operator === "||") {
        list.or = true;
        this.settle();
      }

      return true;
    }

    // The whole list runs in the background, in a shell of its own.
    if (operator === "&" && list.moved) return false;
    this.settle();
    this.list = newList();

    if (operator === ")") return this.closeSubshell();

    return operator === ";" || operator === "\n" || operator === "&";
  }

  private settle() {
    if (this.list.pending) this.place = { ...this.place, sure: false };
  }
}

/** A command's text as the shell read it: Harnesses shorten or wrap what they report. */
export const sentText = (
  item: Pick<Extract<TurnItem, { readonly _tag: "CommandExecution" }>, "command" | "sentCommand">
) => item.sentCommand ?? shellScript(item.command) ?? item.command;

/**
 * The directories a command started in `cwd` worked in, in order: every one it can have run in,
 * and those it only passed through. Null when its text doesn't settle that (ADR 0011). A command
 * that opens with `cd` never worked in `cwd` itself, so with `cwd` null, an unknown start, only one
 * that opens with a `cd` to a full path has an answer.
 */
export const commandDirectories = (
  command: string,
  cwd: string | null
): ReadonlyArray<string> | null => {
  if ((cwd !== null && !isAbsolute(cwd)) || envMoves(command)) return null;

  if (!MOVES.test(command.replace(LINE_CONTINUATION, "").replace(QUOTING, "")))
    return cwd === null ? null : [cwd];

  // Another search path for `cd`.
  if (command.includes("CDPATH")) return null;
  const walk = new Walk(cwd);

  for (const token of shellTokens(command)) if (token === null || !walk.read(token)) return null;

  if (!walk.finish()) return null;

  if (walk.leads) return walk.directories;

  return cwd === null ? null : [cwd, ...walk.directories];
};
