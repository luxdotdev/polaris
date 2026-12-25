/**
 * Whether a shell command's text can leave a process running after it returns (ADR 0153): its
 * writes come later, where no snapshot sees them. A script that detaches by itself isn't seen. Pure.
 */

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
const RUNS_TEXT =
  /(?<![\w-])(?:(?:(?:ba|da|z|k|fi)?sh|su)(?:\.exe)?\s(?:[^\n;&|]*\s)?-\w*c|eval|ssh|trap)(?!\S)/;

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

/** Whether the command `words` runs, behind any wrappers, hands work to another process. */
const runsElsewhere = (words: ReadonlyArray<string>): boolean => {
  let wrapped = false;
  let option = false;

  for (const [at, word] of words.entries()) {
    const name = word.slice(word.lastIndexOf("/") + 1);

    if (RUNS_ELSEWHERE.has(name)) return true;

    if (HANDS_OVER.get(name)?.test(words.slice(at + 1, at + 1 + READ_WORDS).join(" "))) return true;
    const wrapper = WRAPPERS.has(name);

    // An option may take the next word as its value; `timeout` takes a number.
    const passes =
      wrapper ||
      KEYWORDS.has(word) ||
      /^\w+=/.test(word) ||
      (wrapped && (option || /^[-\d]/.test(word)));

    if (!passes) return false;
    wrapped ||= wrapper;
    option = word.startsWith("-");
  }

  return false;
};

const detaches = (text: string) =>
  BACKGROUND.test(text) ||
  DETACHES.test(text) ||
  text.split(/[\n;&|(){}`]/).some((one) => runsElsewhere(one.trim().split(/\s+/)));

const INTERPRETER = /(?<![\w.-])(?:python[\d.]*|node|bun|deno|perl|ruby)(?:\.exe)?(?![\w.-])/;

const CODE_FLAG = /\s(?:-\w*[ceEp]|--eval|--print|eval)(?!\S)/;

/** Whether an interpreter in `plain` is given its program as an argument. */
const runsCode = (plain: string) =>
  plain.split(/[\n;&|]/).some((one) => {
    const found = INTERPRETER.exec(one);

    return found !== null && CODE_FLAG.test(one.slice(found.index));
  });

/** A program starting a process it needn't wait for. */
const CODE_DETACHES =
  /\bPopen\s*\(|\bos\.(?:fork|spawn|posix_spawn)|\bfork\s*(?:\(|;|do\b|\{)|\bspawn\s*\(|\bdetached\s*:\s*true|\.unref\s*\(|\bProcess\.(?:detach|daemon)\b/;

/** A program giving a shell some text to run. */
const CODE_RUNS_TEXT = /\bsystem\s*\(|\bpopen\s*\(|\bshell\s*[=:]\s*true|\bexec(?:Sync)?\s*\(/i;

const CODE_STRING = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g;

/** Whether an interpreter's inline program can leave a process running. */
const codeLeaves = (code: string, depth: number): boolean =>
  CODE_DETACHES.test(code) ||
  (CODE_RUNS_TEXT.test(code) &&
    (code.match(CODE_STRING) ?? []).some((text) => leaves(text.slice(1, -1), depth + 1)));

/** Past this many here-documents, their texts are read as commands rather than told apart. */
const MANY = 20;

/** Whether `before` ends inside a quote that no substitution reopened: a `<<` there is only text. */
const endsQuoted = (before: string) =>
  /["'](?:(?!\$\(|`)[^"'])*$/.test(before.replace(NOT_SYNTAX, "_"));

/** Commands inside commands past this depth aren't read: they count as leaving something running. */
const DEEPEST = 8;

const leaves = (command: string, depth: number): boolean => {
  if (depth > DEEPEST) return true;
  const run = new Set<string>();
  const documents: Array<string> = [];

  const withoutDocuments = command.replace(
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
  if (SHELL.test(withoutDocuments)) for (const body of documents) run.add(body);

  if (INTERPRETER.test(withoutDocuments) && documents.some((body) => codeLeaves(body, depth)))
    return true;

  if (EVALS_OUTPUT.test(withoutDocuments)) return true;
  const quoted: Array<string> = [];

  const plain = withoutDocuments.replace(NOT_SYNTAX, (text) => {
    if (text.startsWith("#")) return "";

    if (text.startsWith("\\")) return /[\r\n]/.test(text) ? " " : "_";
    quoted.push(text);

    return "_";
  });

  // A quote read wrongly (`$'it\'s'`, one left open) may hide an operator: the text counts as it is.
  const misread = /['"]/.test(plain) || withoutDocuments.includes("$'");

  if (detaches(plain) || (misread && detaches(withoutDocuments))) return true;

  if (runsCode(plain) && quoted.some((text) => codeLeaves(text.slice(1, -1), depth))) return true;
  const runsText = RUNS_TEXT.test(plain);

  for (const text of quoted)
    if (runsText || (text.startsWith('"') && SUBSTITUTION.test(text))) run.add(text.slice(1, -1));

  return [...run].some((text) => leaves(text, depth + 1));
};

export const leavesRunning = (command: string): boolean => leaves(command, 0);
