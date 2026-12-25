import type { QuoteKind, ShellSubstitution, Token } from "./types.ts";

type FrameKind = "command" | "paren" | "backtick" | "single" | "ansi" | "double";

/** One open quote, group or substitution. Its identity tells a reopened one from the first. */
interface Frame {
  readonly kind: FrameKind;
}

interface Scan {
  readonly text: string;
  readonly stack: Array<Frame>;
  /** Open `` `...` `` substitutions: 0 or 1, since a nested one needs escaping. */
  backticks: number;
  /** Whether a `#` here could start a comment. */
  wordStart: boolean;
  /** Where the last `$'` began. */
  lastAnsi: number;
}

/** The next position, or null where the shells may read the line differently. */
type Step = number | null;

const BLANK_RE = /[ \t\n]/;

const SIMPLE_PARAMETER_RE = /\$\{[\w#%:=+*@?.,/^~[\]!-]*\}/y;

const SIMPLE_ARITHMETIC_RE = /\$?\(\([\w \t+*/%=,.:?-]*\)\)/y;

/** Text zsh, which has no comments at its prompt by default, reads as bash's comment leaves it. */
const PLAIN_COMMENT_RE = /^(?!.*\bcase\b)[^'"`\\$(){}<>!\r]*$/;

const CASE_RE = /case(?=[\s;]|$)/y;

const top = ({ stack }: Scan): Frame => stack[stack.length - 1]!;

const push = (scan: Scan, kind: FrameKind, next: number): number => {
  scan.stack.push({ kind });

  if (kind === "backtick") scan.backticks += 1;
  scan.wordStart = true;

  return next;
};

const pop = (scan: Scan, next: number): number => {
  if (scan.stack.pop()?.kind === "backtick") scan.backticks -= 1;
  scan.wordStart = false;

  return next;
};

/** The end of what a sticky pattern matches at `pos`, or null. */
const matchEnd = (pattern: RegExp, text: string, pos: number): Step => {
  pattern.lastIndex = pos;

  return pattern.test(text) ? pattern.lastIndex : null;
};

/** A `$` in a command or in double quotes. */
const stepDollar = (scan: Scan, pos: number, quoted: boolean): Step => {
  const { text } = scan;
  const next = text[pos + 1] ?? "";
  scan.wordStart = false;

  if (next === "(") {
    return text[pos + 2] === "("
      ? matchEnd(SIMPLE_ARITHMETIC_RE, text, pos)
      : push(scan, "paren", pos + 2);
  }

  // `$[...]` is arithmetic in bash and zsh, with its own quoting, and plain text in fish.
  if (next === "[") return null;

  if (next === "{") return matchEnd(SIMPLE_PARAMETER_RE, text, pos);

  if (next === "'" && !quoted) {
    scan.lastAnsi = pos;

    return push(scan, "ansi", pos + 2);
  }

  return /[$!?#@*]/.test(next) ? pos + 2 : pos + 1;
};

/** An interactive shell may replace `!x` with any earlier command. */
const isHistoryExpansion = ({ text }: Scan, pos: number, quoted: boolean): boolean => {
  const next = text[pos + 1] ?? " ";

  return text[pos] === "!" && !/[\s=(]/.test(next) && !(quoted && next === '"');
};

const stepSingle = (scan: Scan, pos: number): Step => {
  const { text } = scan;

  if (text[pos] === "'") return pop(scan, pos + 1);

  if (text[pos] !== "\\") return pos + 1;

  // fish reads \' as a quote; bash and zsh end the string there.
  if (text[pos + 1] === "'") return null;

  return text[pos + 1] === "\\" ? pos + 2 : pos + 1;
};

const stepAnsi = (scan: Scan, pos: number): Step => {
  if (scan.text[pos] === "'") return pop(scan, pos + 1);

  return scan.text[pos] === "\\" ? pos + 2 : pos + 1;
};

const stepDouble = (scan: Scan, pos: number): Step => {
  const ch = scan.text[pos];

  if (ch === '"') return pop(scan, pos + 1);

  if (ch === "\\") return pos + 2;

  if (ch === "$") return stepDollar(scan, pos, true);

  return isHistoryExpansion(scan, pos, true) ? null : pos + 1;
};

const stepComment = ({ text }: Scan, pos: number): Step => {
  const newline = text.indexOf("\n", pos);
  const end = newline < 0 ? text.length : newline;

  return PLAIN_COMMENT_RE.test(text.slice(pos, end)) ? end : null;
};

const stepParen = (scan: Scan, pos: number): Step => {
  const { text } = scan;

  if (text[pos] === "(") {
    return text[pos + 1] === "("
      ? matchEnd(SIMPLE_ARITHMETIC_RE, text, pos)
      : push(scan, "paren", pos + 1);
  }

  // `(a)#b` starts a comment and `$(a)#b` doesn't.
  return top(scan).kind === "paren" && text[pos + 1] !== "#" ? pop(scan, pos + 1) : null;
};

const stepOperator = (scan: Scan, pos: number): Step => {
  scan.wordStart = true;

  if (!scan.text.startsWith("<<", pos)) return pos + 1;

  // A here-document's text has its own quoting.
  return scan.text[pos + 2] === "<" ? pos + 3 : null;
};

const stepWord = (scan: Scan, pos: number): Step => {
  if (isHistoryExpansion(scan, pos, false)) return null;

  // A `case` pattern ends in a `)` that closes nothing.
  if (scan.wordStart && matchEnd(CASE_RE, scan.text, pos) !== null) return null;
  scan.wordStart = false;

  return pos + 1;
};

const stepCommand = (scan: Scan, pos: number): Step => {
  const ch = scan.text[pos] ?? "";

  if (BLANK_RE.test(ch)) {
    scan.wordStart = true;

    return pos + 1;
  }

  switch (ch) {
    case "\\":
      scan.wordStart &&= scan.text[pos + 1] === "\n";

      return pos + 2;
    case "'":
      return push(scan, "single", pos + 1);
    case '"':
      return push(scan, "double", pos + 1);
    case "$":
      return stepDollar(scan, pos, false);
    case "(":
    case ")":
      return stepParen(scan, pos);
    case ";":
    case "&":
    case "|":
    case "<":
    case ">":
      return stepOperator(scan, pos);
    case "#":
      return scan.wordStart ? stepComment(scan, pos) : pos + 1;
    case "\r":
      return null;
    default:
      return stepWord(scan, pos);
  }
};

/** A backtick ends the substitution it is in, whatever quotes are open there. */
const stepBacktick = (scan: Scan, pos: number): Step => {
  const { kind } = top(scan);

  if (scan.backticks > 0) return kind === "backtick" ? pop(scan, pos + 1) : null;

  if (kind === "single" || kind === "ansi") return pos + 1;

  // Inside double quotes the shell also drops the backslash before a `"`.
  return scan.stack.some((frame) => frame.kind === "double")
    ? null
    : push(scan, "backtick", pos + 1);
};

const step = (scan: Scan, pos: number): Step => {
  const ch = scan.text[pos] ?? "";

  if (ch === "`") return stepBacktick(scan, pos);

  // Inside backticks the shell drops these backslashes first, then reads the rest again.
  if (ch === "\\" && scan.backticks > 0 && /[`$\\"]/.test(scan.text[pos + 1] ?? "")) return null;

  switch (top(scan).kind) {
    case "single":
      return stepSingle(scan, pos);
    case "ansi":
      return stepAnsi(scan, pos);
    case "double":
      return stepDouble(scan, pos);
    default:
      return stepCommand(scan, pos);
  }
};

const quoteOf = ({ kind }: Frame): QuoteKind | undefined => {
  if (kind === "single") return "'";

  if (kind === "double") return '"';

  return kind === "ansi" ? undefined : null;
};

/** Whether the token was opened, and is still being typed, in the quotes the tokenizer saw. */
const agrees = (scan: Scan, token: Pick<Token, "start" | "quote">, opened: Frame | undefined) => {
  const quote = quoteOf(top(scan));
  const around = quote === null ? top(scan) : scan.stack[scan.stack.length - 2];

  return quote === token.quote && around === opened && scan.lastAnsi < token.start;
};

/**
 * Whether `text`, a line up to the cursor, ends inside a `` `...` `` substitution as bash 3.2 to
 * 5.3, zsh and fish read it. "unsure" where they differ, where the scan doesn't follow the syntax,
 * and where it disagrees with the tokenizer about the quotes `token` is in.
 */
export const substitutionAt = (
  text: string,
  token: Pick<Token, "start" | "quote">
): ShellSubstitution => {
  const scan: Scan = {
    text,
    stack: [{ kind: "command" }],
    backticks: 0,
    wordStart: true,
    lastAnsi: -1,
  };

  let opened: Frame | undefined;
  let pos = 0;

  while (pos < text.length) {
    if (pos === token.start) opened = top(scan);
    const next = step(scan, pos);

    if (next === null) return "unsure";
    pos = next;
  }

  if (token.start === text.length) opened = top(scan);

  if (!agrees(scan, token, opened)) return "unsure";

  return scan.backticks > 0 ? "backticks" : "none";
};
