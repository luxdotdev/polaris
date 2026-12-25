/** A shell command's words and operators, in one pass; what it can't delimit surely ends it. */

export interface ShellWord {
  readonly kind: "word";
  /** Without its quotes and escapes; an expansion stays as written. */
  readonly text: string;
  readonly quoted: boolean;
  /** Holds a `$` or a backslash whose effect isn't worked out. */
  readonly expands: boolean;
  /** Stands for exactly its text: no expansion, glob or `~`. */
  readonly plain: boolean;
}

export type ShellToken =
  | ShellWord
  | { readonly kind: "operator"; readonly text: string }
  | { readonly kind: "redirect"; readonly text: string };

const SKIPPED = /(?:[ \t]|\\\n)+/y;

const COMMENT = /#[^\n]*/y;

const REDIRECT = /&>>?|<<<|<<|<>|<&|>>|>&|>\||[<>]/y;

const OPERATOR = /&&|\|\||\|&|;;|;&|;\||\(\(|[;&|()\n]/y;

const BARE = /[^ \t\n;&|()<>"'`$\\]+/y;

const SINGLE = /'[^']*'/y;

const IN_DOUBLE = /[^"\\$`]+/y;

/** `$NAME`, `$?`, a `${…}` with nothing nested, and a `$(…)` with no quote or bracket in it. */
const EXPANSION = /\$(?:\w+|[?!#@*$-]|\{[\w[\]@*#:%/.?+=-]*\}|\([^()"'`\\<#]*\)|(?![({]))/y;

const EXPANDS_FILES = /[*?[\]{}~]|^=/;

/** A backslash double quotes keep as it is, as in a Windows path. */
const KEPT_BACKSLASH = /\\(?![$`"\\\n])/y;

const FILE_DESCRIPTOR = /^\d+$/;

class Scanner {
  private at = 0;

  constructor(private readonly source: string) {}

  /** The next token; undefined at the end, null when it can't be told where one ends. */
  next(): ShellToken | null | undefined {
    this.take(SKIPPED);

    if (this.take(COMMENT) !== null) this.take(SKIPPED);

    if (this.at >= this.source.length) return undefined;
    const redirect = this.take(REDIRECT);

    // A here-document's lines aren't commands of this shell.
    if (redirect !== null) return redirect === "<<" ? null : { kind: "redirect", text: redirect };
    const operator = this.take(OPERATOR);

    if (operator !== null) return { kind: "operator", text: operator };
    const word = this.word();

    return word !== null && this.isDescriptor(word) ? this.next() : word;
  }

  private take(pattern: RegExp): string | null {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.source)?.[0] ?? null;

    if (found !== null) this.at += found.length;

    return found;
  }

  /** `2` in `2>file`. */
  private isDescriptor({ text, quoted }: ShellWord) {
    return !quoted && FILE_DESCRIPTOR.test(text) && /[<>]/.test(this.source.charAt(this.at));
  }

  private word(): ShellWord | null {
    const word = { text: "", quoted: false, expands: false, plain: true };

    for (;;) {
      const bare = this.take(BARE);

      if (bare !== null) {
        word.plain &&= !EXPANDS_FILES.test(bare);
        word.text += bare;
        continue;
      }

      const c = this.source.charAt(this.at);

      if (!/["'`$\\]/.test(c)) return { kind: "word", ...word };
      const piece = c === '"' ? this.double() : this.piece(c);

      if (piece === null) return null;
      word.text += piece.text;
      word.quoted ||= c !== "$";
      word.expands ||= piece.expands;
      word.plain &&= piece.plain;
    }
  }

  /** What a quote, backslash or `$` outside double quotes stands for. */
  private piece(c: string) {
    if (c === "'") {
      const single = this.take(SINGLE);

      return single === null ? null : { text: single.slice(1, -1), expands: false, plain: true };
    }

    if (c === "$") {
      const text = this.take(EXPANSION);

      // `$'…'` and `$"…"` are quotes of their own.
      return text === null || (text === "$" && /["']/.test(this.source.charAt(this.at)))
        ? null
        : { text, expands: true, plain: false };
    }

    if (c === "`" || this.at + 1 >= this.source.length) return null;
    const escaped = this.source.charAt(this.at + 1);
    this.at += 2;

    return { text: escaped === "\n" ? "" : escaped, expands: false, plain: true };
  }

  private double() {
    let text = "";
    let expands = false;
    let plain = true;
    this.at += 1;

    while (this.source.charAt(this.at) !== '"') {
      const literal = this.take(IN_DOUBLE);
      const kept = literal ?? this.take(KEPT_BACKSLASH);
      const piece = kept ?? this.take(EXPANSION) ?? this.escapedInDouble();

      if (piece === null) return null;
      text += piece;
      // `sh -c` reads a kept backslash again, so the word isn't settled for it.
      expands ||= literal === null;
      plain &&= kept !== null;
    }

    this.at += 1;

    return { text, expands, plain };
  }

  private escapedInDouble() {
    if (this.source.charAt(this.at) !== "\\" || this.at + 1 >= this.source.length) return null;
    this.at += 2;

    return this.source.slice(this.at - 2, this.at);
  }
}

/** The tokens of `source` in order; a null, always the last, says the rest can't be read. */
export function* shellTokens(source: string): Generator<ShellToken | null> {
  const scanner = new Scanner(source);

  for (;;) {
    const token = scanner.next();

    if (token === undefined) return;
    yield token;

    if (token === null) return;
  }
}
