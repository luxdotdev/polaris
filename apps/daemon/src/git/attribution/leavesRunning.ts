/**
 * Whether a shell command's text can leave a process running after it returns (ADR 0153): its
 * writes come later, where no snapshot sees them. A script that detaches by itself isn't seen. Pure.
 */
import { isReadOnlyCommand } from "../../harness/readOnlyCommand.ts";
import { codeLeaves, type InlineCode } from "./inlineCode.ts";
import { pipedPrograms } from "./pipes.ts";

/** A here-document: the rest of its first line, continued lines too, then its text. Not `$((1<<N))`. */
const HEREDOC =
  /(?<!<)<<-?[ \t]*(["']?)([\w.-]+)(?![\w.-]|\)\))\1(?=((?:\\\r?\n|[^\n])*))\3\n([^]*?)\n?[ \t]*\2(?![^\s;&|)"'`])/g;

/** A line continued, an escape, a comment, or a quoted stretch: none is an operator. */
const NOT_SYNTAX = /\\\r?\n|\\.|(?<![^\s;&|(])#[^\n]*|'[^']*'|"(?:\\[^]|[^"\\])*"/g;

/** A lone `&`: not `&&`, nor part of a redirection or pipe (`2>&1`, `&>`, `<&3`, `|&`). */
const BACKGROUND = /(?<![&|<>])&(?![&>])/;

/** Programs that only ever detach, wherever they stand (`find -exec nohup …`). */
const DETACHES =
  /(?<![^\s;&|(`/])(?:nohup|setsid|disown|daemonize|systemd-run|start-stop-daemon|start-process|start-job)(?![^\s;&|)`])/i;

/** Shells that run a quoted argument, or their input, as a command. */
const RUNS_TEXT = /(?<![\w-])(?:eval|ssh|trap)(?!\S)/;

const TAKES_TEXT = /(?<![\w-])(?:(?:ba|da|z|k|fi)?sh|su|pwsh|powershell)(?:\.exe)?(?=\s)/i;

const TEXT_FLAG = /\s-(?:\w*c|command)(?!\S)|<<</i;

const SHELL = /(?<![\w.-])(?:(?:ba|da|z|k|fi)?sh|ssh|su|eval|source)(?![\w.-])/;

/** `eval` of what another command prints, which isn't in the text. Not the common shell set-ups. */
const EVALS_OUTPUT =
  /(?<![\w-])eval\s+"?(?:`|\$\()(?![^`)]*\s(?:shellenv|env|hook|init|activate)(?![\w-]))/;

const SUBSTITUTION = /`|\$\(/;

/** Common words too, so these count only as the command run. */
const RUNS_ELSEWHERE = new Set(["at", "batch", "screen", "tmux", "coproc"]);

const CONTAINERS =
  /^(?:.*\s)?(?:(?:run|up|exec)\s(?:.*\s)?(?:-(?:(?!d)[a-z])*d[a-z]*|--detach(?:=true)?|--wait)(?!\S)|(?:start|restart|unpause|deploy)(?!\S))/i;

const STARTS = /^(?:.*\s)?(?:re)?start(?!\S)/;

/** Programs that hand work to a service or container in some of their uses: the words after them tell. */
const HANDS_OVER: ReadonlyMap<string, RegExp> = new Map([
  ["docker", CONTAINERS],
  ["docker-compose", CONTAINERS],
  ["podman", CONTAINERS],
  ["podman-compose", CONTAINERS],
  ["nerdctl", CONTAINERS],
  ["pm2", /^(?:.*\s)?(?:(?:re)?start|startOr\w+|reload|resurrect|deploy)(?!\S)/],
  ["forever", STARTS],
  ["systemctl", /^(?:.*\s)?(?:(?:[\w-]+-)?(?:re)?start|isolate|--now)(?!\S)/],
  ["launchctl", /^(?:load|bootstrap|kickstart|start|submit)(?!\S)/],
  ["service", STARTS],
  ["rc-service", STARTS],
  ["supervisorctl", STARTS],
  ["brew", /^services\s+(?:run|(?:re)?start)(?!\S)/],
]);

/** How many words after such a program are read for what it does. */
const READ_WORDS = 100;

const KEYWORDS = new Set(["then", "do", "else", "if", "elif", "while", "until", "!"]);

/** Commands that run the command after their own options. */
const WRAPPERS = new Set([
  "sudo",
  "env",
  "exec",
  "time",
  "command",
  "timeout",
  "nice",
  "xargs",
  "npx",
  "bunx",
]);

/** `sudo`'s option to run the command in the background, alone or among others that take no value. */
const SUDO_BACKGROUND = /^(?:--background|-[AEHKnPSsik]*b\w*)$/;

/** Whether the command `words` runs, behind any wrappers, hands work to another process. */
const runsElsewhere = (words: ReadonlyArray<string>): boolean => {
  let wrapped = false;
  let option = false;
  let sudo = false;

  for (const [at, word] of words.entries()) {
    const name = word.slice(word.lastIndexOf("/") + 1);

    if (RUNS_ELSEWHERE.has(name)) return true;

    if (HANDS_OVER.get(name)?.test(words.slice(at + 1, at + 1 + READ_WORDS).join(" "))) return true;

    if (sudo && SUDO_BACKGROUND.test(word)) return true;
    const wrapper = WRAPPERS.has(name);

    // An option may take the next word as its value; `timeout` takes a number.
    const passes =
      wrapper ||
      KEYWORDS.has(word) ||
      /^\w+=/.test(word) ||
      (wrapped && (option || /^[-\d]/.test(word)));

    if (!passes) return false;
    wrapped ||= wrapper;
    sudo = wrapper ? name === "sudo" : sudo;
    option = word.startsWith("-");
  }

  return false;
};

const detaches = (text: string) =>
  BACKGROUND.test(text) ||
  DETACHES.test(text) ||
  text.split(/[\n;&|(){}`]/).some((one) => runsElsewhere(one.trim().split(/\s+/)));

/** One whose program an argument may hold; awk's is always one. */
const INTERPRETER =
  /(?<![\w.-])(?:python[\d.]*|node|bun|deno|tsx|perl|ruby|php|lua|osascript|[gmn]?awk)(?:\.exe)?(?![\w.-])/;

const CODE_FLAG = /\s(?:-\w*[ceEpr]|--eval|--print|eval)(?!\S)|^\S+(?:\s+-\S*)*\s*<<<|^[gmn]?awk\s/;

/** Whether what follows the first `program` of any command in `text` matches: linear in its length. */
const follows = (text: string, program: RegExp, then: RegExp) =>
  text.split(/[\n;&|]/).some((one) => {
    const found = program.exec(one);

    return found !== null && then.test(one.slice(found.index));
  });

const RUNS_CODE = new RegExp(`${INTERPRETER.source}|${SHELL.source}`);

/** One that reads its program from a here-document. */
const READS_DOCUMENT = /^\S+(?:\s+-\S*)*\s*<<(?!<)/;

/** The whole program is a variable or what another command prints. */
const UNSEEN_PROGRAM =
  /^(?:[^"'$`]*\s-\w*[cer]|\S+(?:\s+-\S*)*\s*<<<)\s*"?(?:\$\(|`|\$(?:\w+|\{\w+\})\s*(?:"|$|[\s)]))/;

/** Languages that run what is in backticks. */
const TICKS = /(?<![\w.-])(?:perl|ruby|php)(?![\w.-])/;

const VARIABLE = /\$(?:\w+|\{\w+\})/g;

/** `<(…)` and `>(…)`: nobody waits for what runs there, unless it only reads. */
const substitutes = (bare: string) =>
  bare
    .split(/[<>]\(/)
    .slice(1)
    .some((rest) => {
      const end = rest.indexOf(")");

      return end < 0 || !isReadOnlyCommand(rest.slice(0, end).replace(VARIABLE, "_"));
    });

/** What a double-quoted argument is once the shell has read its escapes. */
const unescaped = (quoted: string) =>
  quoted.startsWith('"') ? quoted.slice(1, -1).replace(/\\(["$`\\])/g, "$1") : quoted.slice(1, -1);

/** Past this many here-documents, their texts are read as commands rather than told apart. */
const MANY = 20;

/** Whether `before` ends inside a quote that no substitution reopened: a `<<` there is only text. */
const endsQuoted = (before: string) =>
  /["'](?:(?!\$\(|`)[^"'])*$/.test(before.replace(NOT_SYNTAX, "_"));

/** A command's text apart from its here-documents, and what of them a shell runs. */
const apart = (command: string) => {
  const run = new Set<string>();
  const documents: Array<string> = [];

  const text = command.replace(
    HEREDOC,
    (_whole, quote: string, _end: string, rest: string, body: string, at: number) => {
      documents.push(body);

      // The shell runs an unquoted document's substitutions itself.
      if (
        (quote === "" && SUBSTITUTION.test(body)) ||
        documents.length > MANY ||
        endsQuoted(command.slice(0, at))
      )
        run.add(body);

      return ` ${rest}\n`;
    }
  );

  // Whichever shell the command starts may read any of them, or a script one was written to.
  if (SHELL.test(text)) for (const body of documents) run.add(body);

  return { text, documents, run };
};

/** A word that reads the same without its quotes. */
const WORD = /^[\w.,/:=@%+-]+$/;

/** An escape `printf` or `echo -e` turns into another character. */
const CODED = /\\[0-7xuU]/;

/** A quoted stretch without its quotes: a word as it is, else `_`, with `$` when it isn't all there. */
const bareOf = (found: string): string => {
  const text = found.slice(1, -1);

  if (WORD.test(text)) return text;

  // An option that isn't a plain word can't be told from one that writes.
  if (text.startsWith("-") || (found.startsWith('"') && SUBSTITUTION.test(text))) return "$(_)";

  return CODED.test(text) || (found.startsWith('"') && text.includes("$")) ? "$_" : "_";
};

/** `text` with its quoted stretches, escapes and comments out of the way. */
const unquoted = (text: string) => {
  const quoted: Array<string> = [];

  const without = (escape: string, stretch: (found: string) => string) =>
    text.replace(NOT_SYNTAX, (found) => {
      if (found.startsWith("#")) return "";

      if (found.startsWith("\\")) return /[\r\n]/.test(found) ? " " : escape;

      return stretch(found);
    });

  const plain = without("_", (found) => {
    quoted.push(found);

    return "_";
  });

  // A quote read wrongly (`$'it\'s'`, one left open) may hide an operator: the text counts as it is.
  const misread = /['"]/.test(plain) || text.includes("$'");

  return { plain, bare: without("$_", bareOf), quoted, misread };
};

/** The programs an interpreter in the command may be given: its here-documents and arguments. */
const programsIn = (
  command: string,
  plain: string,
  {
    documents,
    quoted,
    piped,
  }: Record<"documents" | "quoted", ReadonlyArray<string>> & {
    readonly piped: boolean;
  }
): ReadonlyArray<InlineCode> => {
  if (!INTERPRETER.test(plain)) return [];
  const ticks = TICKS.test(plain);
  const given = piped || follows(command, INTERPRETER, READS_DOCUMENT);
  const inArguments = piped || follows(plain, INTERPRETER, CODE_FLAG);

  return [
    ...documents.map((code) => ({ code, given, ticks })),
    ...(inArguments ? quoted : []).map((text) => ({ code: unescaped(text), given: true, ticks })),
  ];
};

/** Commands inside commands past this depth aren't read: they count as leaving something running. */
const DEEPEST = 8;

const leaves = (command: string, depth: number): boolean => {
  if (depth > DEEPEST) return true;
  const { text, documents, run } = apart(command);

  if (EVALS_OUTPUT.test(text) || follows(text, RUNS_CODE, UNSEEN_PROGRAM)) return true;
  const { plain, bare, quoted, misread } = unquoted(text);

  if (detaches(plain) || (misread && detaches(text)) || substitutes(bare)) return true;
  const programs = pipedPrograms(bare, documents.length > 0);

  if (programs === "unseen") return true;
  const piped = programs === "shown";
  const inner = (one: string) => leaves(one, depth + 1);

  if (programsIn(command, plain, { documents, quoted, piped }).some((it) => codeLeaves(it, inner)))
    return true;

  const runsText = piped || RUNS_TEXT.test(plain) || follows(plain, TAKES_TEXT, TEXT_FLAG);

  for (const one of quoted)
    if (runsText || (one.startsWith('"') && SUBSTITUTION.test(one))) run.add(one.slice(1, -1));

  return [...run].some(inner);
};

export const leavesRunning = (command: string): boolean => leaves(command, 0);
