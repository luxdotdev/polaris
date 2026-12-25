/**
 * Whether a program given inline to an interpreter (`python3 -c`, `perl -e`, a here-document) can
 * leave a process running (ADR 0153). What a module or file it loads starts isn't seen. Pure.
 */

/** Starts a process it needn't wait for, in the syntax of a call: a file may only hold prose. */
const CALLS_START =
  /\bPopen\b|\bpopen\d?\s*\(|\bos\.(?:fork|spawn|posix_spawn)|\bfork\s*(?:\(|;|do\b|\{)|\bspawn\s*\(|\bcreate_subprocess_|\bproc_open\b|\bdetached\s*:\s*true|\.unref\s*\(|\bDeno\.run\b|\bProcess\.(?:detach|daemon)\b/;

/** Any word for one, and code built as it runs: enough in a program the interpreter is given. */
const MAY_START =
  /\b(?:v?fork(?:pty)?|popen\d?|posix_spawn\w*|spawn(?!Sync)\w*|startfile|detached|unref|daemonize)\b|\b(?:pcntl_fork|proc_open)\b|\bdo script\b|__import__|\bgetattr\s*\(\s*(?:os|subprocess)\b|(?<![.\w])(?:exec|eval)\s*\((?!\s*["'`])/i;

/** Gives a shell some text to run, or runs another program with arguments. */
const RUNS_TEXT =
  /\bsystem\b|\b(?:shell_)?exec\w*|\bpassthru\b|\bpopen\b|\bshell\s*[=:]\s*true|\bsubprocess\b|\bdo shell script\b/i;

/** Perl's and Ruby's own quotes for a shell command, whose text isn't read. */
const SHELL_QUOTE = /(?<![\w$@%&-])(?:qx\s*[^\w\s,;=)]|%x[^\w\s])/;

/** Node's `exec` is waited for only while the program itself goes on. */
const LEAVES_EXEC = /\bchild_process\b[^]*\bexec(?:File)?\s*\([^]*\bprocess\.exit\b/;

const STRING = /'''[^]*?'''|"""[^]*?"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g;

const LIST = /\[[^[\]]*\]/g;

const inside = (text: string) => text.replace(/^(?:'''|"""|['"`])|(?:'''|"""|['"`])$/g, "");

const strings = (code: string) => (code.match(STRING) ?? []).map(inside);

export interface InlineCode {
  readonly code: string;
  /** Whether the interpreter runs it for certain, not only a file it was written to. */
  readonly given: boolean;
  /** Whether its language runs what is in backticks. */
  readonly ticks: boolean;
}

/** `leaves` answers the same for a shell command it runs. */
export const codeLeaves = (
  { code: written, given, ticks }: InlineCode,
  leaves: (command: string) => boolean
): boolean => {
  // An escape in `$'…'` would hide the word after it.
  const code = written.replace(/\\[nrt]/g, " ");

  if (CALLS_START.test(code) || LEAVES_EXEC.test(code)) return true;

  if (given && (MAY_START.test(code) || SHELL_QUOTE.test(code))) return true;

  if (!RUNS_TEXT.test(code) && !(ticks && code.includes("`"))) return false;
  const lists = (written.match(LIST) ?? []).map((list) => strings(list).join(" "));

  return [...strings(written), ...lists].some(leaves);
};
