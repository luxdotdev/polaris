/**
 * Splits a shell script into its simple commands, words unquoted: enough of POSIX sh to find
 * `git` and `gh` invocations in a Harness's shell tool call. Never runs or expands anything.
 */

/** A word of a simple command: its text with quotes removed; `dynamic` when an expansion made it. */
export interface Word {
  readonly text: string;
  readonly dynamic: boolean;
}

/**
 * How a command joins the one before it: `&&`, `||`, `|`, or anything else that runs it next
 * regardless (`;`, a newline, `&`, a parenthesis).
 */
export type Joint = "and" | "or" | "pipe" | "next";

/** A simple command and how it joins the one before it. */
export interface Statement {
  readonly words: ReadonlyArray<Word>;
  readonly joint: Joint;
  /** Its standard output goes to a file (`> log`, `&> log`), so the transcript doesn't show it. */
  readonly muted?: boolean;
}

type Token =
  | { readonly kind: "word"; readonly word: Word }
  | { readonly kind: "break"; readonly joint: Joint }
  | { readonly kind: "muted" };

const NEXT: Token = { kind: "break", joint: "next" };

const BLANK = new Set([" ", "\t"]);

const OPERATORS = new Set(["&", "|", ";", "(", ")"]);

const JOINTS: ReadonlyMap<string, Joint> = new Map([
  ["&&", "and"],
  ["||", "or"],
  ["|&", "pipe"],
]);

const DOUBLE_ESCAPES = new Set(["$", "`", '"', "\\", "\n"]);

const NAME = /[A-Za-z0-9_@*#?$!-]/;

const WORD_END = /[\s;&|<>()]/;

interface Heredoc {
  readonly delimiter: string;
  readonly strip: boolean;
}

class Scanner {
  readonly tokens: Array<Token> = [];
  i: number;
  private text = "";
  private dynamic = false;
  private open = false;
  private dropNext = false;
  private depth = 0;
  private done = false;
  private heredocs: Array<Heredoc> = [];

  readonly src: string;
  /** Inside `$(…)`: stop at its closing parenthesis. */
  readonly nested: boolean;

  constructor(src: string, start: number, nested: boolean) {
    this.src = src;
    this.nested = nested;
    this.i = start;
  }

  scan(): number {
    while (!this.done && this.i < this.src.length) this.step();
    this.endWord();

    return this.i;
  }

  private step() {
    const c = this.src.charAt(this.i);

    if (BLANK.has(c)) return this.blank();

    if (c === "\n") return this.newline();

    if (c === "#" && !this.open) return this.skipLine();

    if (c === "'") return this.single();

    if (c === '"') return this.double();

    if (c === "\\") return this.escape();

    if (c === "$" || c === "`") return this.expansion(false);

    if (c === "<" || c === ">" || this.src.startsWith("&>", this.i)) return this.redirect();

    if (OPERATORS.has(c)) return this.operator(c);

    this.append(c);
    this.i += 1;
  }

  private blank() {
    this.endWord();
    this.i += 1;
  }

  private newline() {
    this.endWord();
    this.tokens.push(NEXT);
    this.i += 1;
    this.skipHeredocs();
  }

  private skipLine() {
    const end = this.src.indexOf("\n", this.i);
    this.i = end === -1 ? this.src.length : end;
  }

  private single() {
    const end = this.src.indexOf("'", this.i + 1);
    const close = end === -1 ? this.src.length : end;
    this.append(this.src.slice(this.i + 1, close));
    this.i = close + 1;
  }

  private double() {
    this.open = true;
    this.i += 1;

    while (this.i < this.src.length && this.src.charAt(this.i) !== '"') this.doubleChar();
    this.i += 1;
  }

  private doubleChar() {
    const c = this.src.charAt(this.i);
    const next = this.src.charAt(this.i + 1);

    if (c === "\\" && DOUBLE_ESCAPES.has(next)) {
      if (next !== "\n") this.append(next);
      this.i += 2;
    } else if (c === "$" || c === "`") {
      this.expansion(true);
    } else {
      this.append(c);
      this.i += 1;
    }
  }

  private escape() {
    const next = this.src.charAt(this.i + 1);

    if (next !== "\n") this.append(next);
    this.i += 2;
  }

  /** `$(…)`, `${…}`, `$NAME` and backticks stay as written and mark the word dynamic. */
  private expansion(quoted: boolean) {
    const start = this.i;
    const end = this.expansionEnd(quoted);

    if (end === start + 1 && this.src.charAt(start) === "$") {
      this.append("$");
    } else {
      this.append(this.src.slice(start, end));
      this.dynamic = true;
    }

    this.i = Math.max(end, start + 1);
  }

  private expansionEnd(quoted: boolean): number {
    const at = this.i;
    const next = this.src.charAt(at + 1);

    if (this.src.charAt(at) === "`") return closing(this.src, at + 1, "`");

    if (next === "(") return new Scanner(this.src, at + 2, true).scan() + 1;

    if (next === "{") return closing(this.src, at + 2, "}");

    if (next === "'" && !quoted) return this.ansiQuote();

    let end = at + 1;

    while (end < this.src.length && NAME.test(this.src.charAt(end))) end += 1;

    return end === at + 1 ? at + 1 : end;
  }

  /** `$'…'`: its text, without decoding escapes. */
  private ansiQuote(): number {
    this.i += 1;
    this.single();

    return this.i;
  }

  private operator(c: string) {
    if (c === "(") this.depth += 1;

    if (c === ")" && this.nested && this.depth === 0) {
      this.done = true;

      return;
    }

    if (c === ")") this.depth -= 1;
    this.endWord();
    const pair = this.src.slice(this.i, this.i + 2);
    const joint = JOINTS.get(pair) ?? (c === "|" ? "pipe" : "next");
    this.tokens.push({ kind: "break", joint });
    this.i += JOINTS.has(pair) ? 2 : 1;
  }

  /** `n>`, `>>`, `>&2`, `&>`: the file named after it is not an argument; `<<` starts a heredoc. */
  private redirect() {
    const fd = this.open && /^\d+$/.test(this.text) && !this.dynamic ? this.text : "";

    if (fd === "") this.endWord();
    else this.reset();

    if (this.src.startsWith("<<", this.i) && !this.src.startsWith("<<<", this.i))
      return this.heredoc();

    const start = this.i;

    while (/[<>&|]/.test(this.src.charAt(this.i))) this.i += 1;

    if (this.src.charAt(this.i - 1) === "&" && /[\d-]/.test(this.src.charAt(this.i))) {
      while (/[\d-]/.test(this.src.charAt(this.i))) this.i += 1;

      return;
    }

    const operator = this.src.slice(start, this.i);

    if ((fd === "" || fd === "1") && /^&?>/.test(operator)) this.tokens.push({ kind: "muted" });
    this.dropNext = true;
  }

  private heredoc() {
    this.i += 2;
    const strip = this.src.charAt(this.i) === "-";

    if (strip) this.i += 1;

    while (BLANK.has(this.src.charAt(this.i))) this.i += 1;
    const start = this.i;

    while (this.i < this.src.length && !WORD_END.test(this.src.charAt(this.i))) this.i += 1;
    const delimiter = this.src.slice(start, this.i).replaceAll(/["'\\]/g, "");
    this.heredocs.push({ delimiter, strip });
  }

  private skipHeredocs() {
    for (const { delimiter, strip } of this.heredocs)
      this.i = heredocEnd(this.src, this.i, delimiter, strip);
    this.heredocs = [];
  }

  private append(s: string) {
    this.text += s;
    this.open = true;
  }

  private endWord() {
    if (!this.open) return;

    if (this.dropNext) this.dropNext = false;
    else this.tokens.push({ kind: "word", word: { text: this.text, dynamic: this.dynamic } });
    this.reset();
  }

  private reset() {
    this.text = "";
    this.dynamic = false;
    this.open = false;
  }
}

const closing = (src: string, from: number, close: string): number => {
  let i = from;

  while (i < src.length && src.charAt(i) !== close) i += src.charAt(i) === "\\" ? 2 : 1;

  return Math.min(i + 1, src.length);
};

/** The index after a heredoc body that starts at `from` and ends at the `delimiter` line. */
const heredocEnd = (src: string, from: number, delimiter: string, strip: boolean): number => {
  let i = from;

  while (i < src.length) {
    const end = src.indexOf("\n", i);
    const lineEnd = end === -1 ? src.length : end;
    const line = src.slice(i, lineEnd);
    i = lineEnd + 1;

    if ((strip ? line.replace(/^\t+/, "") : line) === delimiter) return Math.min(i, src.length);
  }

  return src.length;
};

/** The simple commands of `script`, in order, each with how it joins the one before it. */
export const statements = (script: string): ReadonlyArray<Statement> => {
  const scanner = new Scanner(script, 0, false);
  scanner.scan();

  const found: Array<{ words: Array<Word>; joint: Joint; muted: boolean }> = [
    { words: [], joint: "next", muted: false },
  ];

  for (const token of scanner.tokens) {
    const last = found.at(-1);

    if (token.kind === "muted") {
      if (last !== undefined) last.muted = true;
    } else if (token.kind === "word") last?.words.push(token.word);
    else if (last?.words.length === 0) last.joint = weaker(last.joint, token.joint);
    else found.push({ words: [], joint: token.joint, muted: false });
  }

  return found.filter((statement) => statement.words.length > 0);
};

/** Two breaks in a row (`a &&\n b`, `a; (b)`): the conditional one decides. */
const weaker = (first: Joint, second: Joint): Joint => (second === "next" ? first : second);
