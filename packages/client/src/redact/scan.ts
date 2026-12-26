/** Value scanning shared by every rule: where a value starts, where it stops, and its range. */
export const marker = "[redacted]";

/**
 * A value to replace with the marker; `keep` is one that is already only the marker. `after` marks an
 * element's content: a value in the tag before it ends with the tag, at `after`. `whole` marks an
 * attribute's value that is only the marker: what follows it is the rest of the tag. `later` marks a
 * value past other fields, which are scanned on their own. `clipped` marks what is left of a value once
 * the code in it was taken out. `guessed` marks a word known by its place alone: other rules still read
 * it, and what they find goes too. `url` marks a value in a URL, and whether the URL ends with it.
 * `login` marks the password of a login that no tool or word before it names.
 */
export type Span = { readonly start: number; readonly end: number };

export type Range = {
  readonly start: number;
  readonly end: number;
  readonly keep?: boolean;
  readonly after?: number;
  readonly whole?: boolean;
  readonly later?: boolean;
  readonly clipped?: boolean;
  readonly guessed?: boolean;
  readonly url?: "last" | "inside";
  readonly login?: boolean;
};

export type Stop = "assign" | "colon" | "sql" | "word";

export const spaces = /[^\S\r\n]*/y;

export const lineBreak = /[\r\n]/g;

export const endOf = (pattern: RegExp, text: string, start: number): number => {
  pattern.lastIndex = start;

  return pattern.test(text) ? pattern.lastIndex : start;
};

export const nextIndex = (pattern: RegExp, text: string, start: number): number => {
  pattern.lastIndex = start;

  return pattern.exec(text)?.index ?? text.length;
};

export const isQuote = (char: string | undefined): boolean =>
  char === '"' || char === "'" || char === "`";

export const isBreak = (char: string | undefined): boolean => char === "\r" || char === "\n";

/** `:` or `=`, plain, percent-encoded in any number of layers, unicode-escaped or as an HTML entity. */
export const separatorSource = String.raw`(?:[:=]|%(?:25){0,8}3[aAdD]|\\+u003[aAdD]|&(?:#0{0,4}(?:58|61)|#[xX]0{0,4}3[aAdD]|equals|colon);)`;

// Punctuation belongs to the value unless it introduces another field.
const fieldAhead = String.raw`(?=[^\S\r\n]*(?:\\*["'\x60])?[\w.-]+(?:\[[\w.-]*\])*(?:\\*["'\x60])?[^\S\r\n]*${separatorSource})`;

// `\n` in JSON-stringified text ends a line like a real line break; tried once per backslash run.
const escapedBreak = String.raw`(?<!\\)\\+[nr]`;

// Only the first blank of a run is tried, so a run of blanks is read once (V-255).
const fieldStop = String.raw`(?:(?<![^\S\r\n])[^\S\r\n]|[\r\n,;&]|%(?:25){0,8}26|(?<!\\)\\+u0026)${fieldAhead}`;

// An unquoted `key=value` runs to the end of the line unless another field or a flag follows.
const assignStop = new RegExp(
  String.raw`[\r\n]|${escapedBreak}|${fieldStop}|[^\S\r\n](?=-{1,2}[A-Za-z])`,
  "g"
);

const colonStop = new RegExp(String.raw`[\r\n]|${escapedBreak}|${fieldStop}`, "g");

// After a closed quoted value, a following structure such as `{` or `"` is not part of it.
const colonTailStop = new RegExp(String.raw`${colonStop.source}|\s(?=[{[("'])`, "g");

// A shell word: `-u user:pass` and `-phunter2` end at whitespace.
const wordStop = new RegExp(String.raw`\s|${escapedBreak}|${fieldStop}`, "g");

const sqlStop = /[\s;]/g;

const stops: Record<Stop, RegExp> = {
  assign: assignStop,
  colon: colonStop,
  sql: sqlStop,
  word: wordStop,
};

export const stopFor = (stop: Stop): RegExp => stops[stop];

type NextStop = { readonly from: number; readonly found: number };

// The next stop of each kind that was found last: a line of many short values is read once (V-547).
let nextStops = new Map<RegExp, NextStop>();

const nextStop = (pattern: RegExp, text: string, from: number): number => {
  const known = nextStops.get(pattern);

  if (known !== undefined && known.from <= from && from <= known.found) return known.found;
  const found = nextIndex(pattern, text, from);

  nextStops.set(pattern, { from, found });

  return found;
};

/** Where an unquoted value ends that goes on from `from`. */
export const stopAt = (stop: Stop, text: string, from: number): number =>
  nextStop(stops[stop], text, from);

// Only punctuation and blanks after the marker: nothing of a credential is left.
const settled = /[^\p{L}\p{N}_\r\n]*/uy;

/** The value between `start` and `end`, or a kept range when it is already just the marker. */
export const credential = (text: string, start: number, end: number): Range | undefined => {
  if (start >= end) return;

  if (text.startsWith(marker, start) && endOf(settled, text, start + marker.length) >= end) {
    return { start, end, keep: true };
  }

  return { start, end };
};

const noLine = { text: "", from: 0, end: 0 };

let lineCache = noLine;

// Where a far-off closing quote is, by where its value starts; -1 when there is none.
let farQuotes = new Map<number, number>();

// Where a far-off closing bracket is, by where its value starts.
let farBrackets = new Map<number, number>();

/**
 * Drop what was remembered about a text. Call it once the text is done: `===` on another text of the
 * same length compares contents, so a cache kept across calls costs O(n) per ask (ENG-1443).
 */
export const forgetText = () => {
  lineCache = noLine;
  nextStops.clear();

  if (farQuotes.size > 0) farQuotes.clear();

  if (farBrackets.size > 0) farBrackets.clear();
};

/** Run `scan` over another text, such as a decoded copy, without touching what is remembered of this one. */
export const scanApart = <A>(scan: () => A): A => {
  const line = lineCache;
  const quotes = farQuotes;
  const brackets = farBrackets;
  const known = nextStops;

  lineCache = noLine;
  nextStops = new Map();
  farQuotes = new Map();
  farBrackets = new Map();

  try {
    return scan();
  } finally {
    lineCache = line;
    farQuotes = quotes;
    farBrackets = brackets;
    nextStops = known;
  }
};

/** The next `quote` (as spelled: `"` or `\\"`) from `from` on, across lines; -1 when there is none. */
export const nextQuote = (text: string, quote: string, from: number): number => {
  const known = farQuotes.get(from);

  if (known !== undefined) return known;
  let at = text.indexOf(quote, from);

  // `\\\"` is one level deeper than `\"`, so it does not close it.
  while (quote.length > 1 && at > 0 && text[at - 1] === "\\") at = text.indexOf(quote, at + 1);

  if (at < 0 || at - from > 1024) farQuotes.set(from, at);

  return at;
};

/** The next line break at or after `at`, remembered so repeated asks on one line stay linear. */
export const lineEnd = (text: string, at: number): number => {
  if (lineCache.text === text && at >= lineCache.from && at <= lineCache.end) return lineCache.end;
  const end = nextIndex(lineBreak, text, at);

  lineCache = { text, from: at, end };

  return end;
};

const escapedQuote = /\\+["'`]/y;

/** `&quot;`, `&#39;` and `\u0022`: a quote written as an HTML entity or a JSON unicode escape. */
export const encodedQuoteSource = String.raw`&(?:quot|apos|#0{0,4}3[49]|#x0{0,4}2[27]);|\\+u00(?:22|27)`;

const encodedQuote = new RegExp(encodedQuoteSource, "iy");

// A quoted or bracketed key can carry an optional hint before its separator.
export const keyTailSource = String.raw`(?:\\*["'\x60]|${encodedQuoteSource})?\]?(?:[^\S\r\n]+\[[\w ]{0,32}\])?[^\S\r\n]*`;

const keySeparatorAhead = new RegExp(`${keyTailSource}${separatorSource}`, "iy");

// An upcoming key and its value belong to the pair scanner, even if the key looks opaque.
const nonKeyCredential = (text: string, start: number, end: number): Range | undefined =>
  endOf(keySeparatorAhead, text, end) > end ? undefined : credential(text, start, end);

const opaqueWord =
  /[A-Za-z0-9][A-Za-z0-9_-]{11,255}(?=$|[\s"'`),;\]}>&]|\\+(?:["'`nrt]|u00)|\.(?:\s|$))/y;

const nonCredential = /^(?:[\da-f-]+$|sha(?:1|256|384|512)-)/i;

const mixed = (word: string) => /[a-z]/.test(word) && /[A-Z]/.test(word) && /\d/.test(word);

/** A bounded, mixed-case word with digits, excluding hashes, UUIDs and compound paths. */
export const opaqueCredential = (text: string, start: number): Range | undefined => {
  const from = start + openLength(text, start);
  const end = endOf(opaqueWord, text, from);

  if (end === from || !text.startsWith(text.slice(start, from), end)) return;
  const word = text.slice(from, end);

  if (!mixed(word) || nonCredential.test(word)) return;

  return nonKeyCredential(text, from, end);
};

const pinValue = /\d{4,8}(?=$|[\s"'`),;\]}>&]|\\+(?:["'`nrt]|u00)|\.(?:\s|$))/y;

export const pinCredential = (text: string, start: number): Range | undefined => {
  const from = start + openLength(text, start);
  const end = endOf(pinValue, text, from);

  return end > from && text.startsWith(text.slice(start, from), end)
    ? nonKeyCredential(text, from, end)
    : opaqueCredential(text, start);
};

// `token is x`, `password -> x`, `token: is x`, `secret (x)`, `passwd [x]` and a value on the next line.
export const spacedGap =
  /[^\S\r\n]{0,64}(?:(?:is(?=[\s:]):?|[-=]>|→|：)[^\S\r\n]{0,64}|\r?\n[^\S\r\n]{0,64}(?=[(<[]?[\w"'`\\-]{12,274}[)>\]]?[^\S\r\n]{0,16}(?:[\r\n]|$)))?[(<[]?/y;

// Whole words and a short version, as in `tokenizerV2Fast`.
const namedThing = /^[A-Za-z][a-z]{3,}(?:[A-Z][a-z]{2,}|V\d{1,2})+$/;

// `token tokenizerV2Fast`: a name built on the label's own word, not a value.
const namesLabel = (text: string, offset: number, { start, end }: Range): boolean => {
  const label = /[a-z]{5,16}$/i.exec(text.slice(Math.max(0, offset - 16), offset))?.[0];
  const word = text.slice(start, end);

  return (
    label !== undefined &&
    namedThing.test(word) &&
    word.toLowerCase().startsWith(label.toLowerCase()) &&
    /[a-z]/.test(word[label.length] ?? "")
  );
};

export const spacedCredential = (text: string, offset: number): Range | undefined => {
  const range = opaqueCredential(text, endOf(spacedGap, text, offset));

  return range !== undefined && namesLabel(text, offset, range) ? undefined : range;
};

/** `token =` with its value alone on the next line. */
export const nextLineCredential = (text: string, start: number): Range | undefined =>
  isBreak(text[start]) ? spacedCredential(text, start) : undefined;

/** An authenticate call whose only argument is a literal token, not a user or scheme. */
export const singleAuthCredential = (text: string, start: number): Range | undefined => {
  if (!isQuote(text[start])) return;
  const range = opaqueCredential(text, start);

  return range !== undefined && text[endOf(spaces, text, range.end + 1)] === ")"
    ? range
    : undefined;
};

export const quotedEnd = (text: string, start: number, isSql = false): number => {
  const quote = text[start];
  let offset = start + 1;

  for (; offset < text.length && !isBreak(text[offset]); offset++) {
    const char = text[offset];

    if (char === "\\") offset++;
    else if (char === quote && isSql && text[offset + 1] === quote) offset++;
    else if (char === quote) return offset + 1;
  }

  return start;
};

// `\"secret\"` closes at the same escape depth it opened with, on the same line.
const escapedEnd = (text: string, start: number): number => {
  const open = endOf(escapedQuote, text, start);
  const closing = text.slice(start, open);
  const stop = lineEnd(text, open);

  for (
    let at = text.indexOf(closing, open);
    at >= 0 && at < stop;
    at = text.indexOf(closing, at + 1)
  ) {
    if (text[at - 1] !== "\\") return at + closing.length;
  }

  return start;
};

// An encoded quote closes at its next identical spelling on the same line.
const encodedEnd = (text: string, start: number): number => {
  const open = endOf(encodedQuote, text, start);

  if (open === start) return start;
  const at = text.indexOf(text.slice(start, open), open);

  return at < 0 || at > lineEnd(text, open) ? start : at + open - start;
};

export const openLength = (text: string, start: number): number => {
  const char = text[start];

  if (isQuote(char)) return 1;

  if (char === "&") return endOf(encodedQuote, text, start) - start;

  if (char !== "\\") return 0;
  const escaped = endOf(escapedQuote, text, start) - start;

  return escaped > 0 ? escaped : endOf(encodedQuote, text, start) - start;
};

export const closeOf = (text: string, start: number, isSql: boolean): number => {
  if (isQuote(text[start])) return quotedEnd(text, start, isSql);

  return endOf(escapedQuote, text, start) > start
    ? escapedEnd(text, start)
    : encodedEnd(text, start);
};

// What a quoted value glues on as one shell word; the marker followed by it is still live.
export const gluedTail = /[\w'"`\\]/;

// `key: "x" more words` runs on like an unquoted `key: value`, unless another field follows.
const colonTail = (text: string, end: number): number => {
  const stop = nextStop(colonTailStop, text, end);

  return stop === end ? end : nextStop(colonTailStop, text, end + 1);
};

// `'it'\''s'` is how a shell word holds a quote.
const pastQuote = (text: string, close: number): number =>
  text[close - 1] === "'" && text.startsWith("\\''", close) ? close + 2 : close;

// Quoted words glued to more text are one shell word: `'abc'tail` is `abctail`.
const quotedValueEnd = (text: string, start: number, stop: Stop): number => {
  let end = start;

  while (openLength(text, end) > 0) {
    const close = pastQuote(text, closeOf(text, end, stop === "sql"));

    if (close === end) return end === start ? lineEnd(text, start) : end;
    end = close;

    if (stop === "colon" && /[^\S\r\n]/.test(text[end] ?? "")) return colonTail(text, end);

    if (!gluedTail.test(text[end] ?? "")) return end;

    if (openLength(text, end) === 0) return stopAt(stop, text, end);
  }

  return end;
};

/** The first line of a private key, or of any other PEM block. */
export const blockBegin = /-----BEGIN|---- BEGIN/i;

const privateBegin = /----[- ]BEGIN[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?[- ]----/iy;

const privateEnd = /----[- ]END[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?[- ]----/gi;

/** Past the block that begins at `from`. A private key ends at its own END line only, or with the text. */
export const pemEnd = (text: string, from: number): number => {
  const body = endOf(privateBegin, text, from);

  if (body > from) {
    privateEnd.lastIndex = body;

    return privateEnd.test(text) ? privateEnd.lastIndex : text.length;
  }

  const end = text.indexOf("-----END", from);

  if (end < 0) return text.length;
  const close = text.indexOf("-----", end + 8);

  return close < 0 ? text.length : close + 5;
};

const keyGap = String.raw`(?:[ \t]|\\{1,4}[rn]|\r?\n)+`;

// A path may be made of a key's characters too, and runs.
const keyLine = new RegExp(
  String.raw`${keyGap}(?:(?!~?/(?:bin|etc|home|opt|sbin|tmp|usr|var|Users)/)[A-Z0-9+/=]{24,}|(?:Proc-Type|DEK-Info|Comment|Version|Subject):[^\r\n\\;&|<>()$\x60]*)`,
  "iy"
);

const keyTail = new RegExp(
  String.raw`(?:${keyGap}[A-Z0-9+/]{1,72}={0,3})?(?:${keyGap}=[A-Z0-9+/]{4})?(?:${keyGap})?${privateEnd.source}`,
  "iy"
);

const keyEnd = new RegExp(String.raw`(?:${keyGap})?${privateEnd.source}`, "iy");

const privateBegins = new RegExp(privateBegin.source, "gi");

/** The private keys in a range by their shape alone: what else stands before an END line may run. */
export const keysIn = (text: string, start: number, stop: number) => {
  const keys: Array<{ readonly start: number; readonly end: number }> = [];
  let from = nextStop(privateBegins, text, start);

  while (from < stop) {
    const body = endOf(privateBegin, text, from);
    let end = body;

    for (let next = endOf(keyLine, text, end); next > end; next = endOf(keyLine, text, end)) {
      end = next;
    }

    end = endOf(end > body ? keyTail : keyEnd, text, end);
    keys.push({ start: from, end });
    from = nextStop(privateBegins, text, end);
  }

  return keys;
};

// `"""`, `'''` and the same escaped: a TOML or Python string that runs over lines.
const tripleQuote = /(\\{0,7}["'])\1\1/y;

// Past a triple-quoted string; `start` when none opens there or it never closes.
const tripleEnd = (text: string, start: number): number => {
  const open = endOf(tripleQuote, text, start);

  if (open === start) return start;
  const quote = text.slice(start, open);
  const close = nextQuote(text, quote, open);

  return close < 0 ? start : close + quote.length;
};

export const valueEnd = (text: string, start: number, stop: Stop): number => {
  const triple = tripleEnd(text, start);

  if (triple > start) return triple;
  const open = openLength(text, start);

  const block = text.slice(start + open, start + open + 10);

  if (blockBegin.test(block)) {
    const pemClose = pemEnd(text, start + open);

    const end = text.startsWith(text.slice(start, start + open), pemClose)
      ? pemClose + open
      : pemClose;

    if (!gluedTail.test(text[end] ?? "")) return end;

    return openLength(text, end) > 0 ? quotedValueEnd(text, end, stop) : stopAt(stop, text, end);
  }

  if (open > 0) return quotedValueEnd(text, start, stop);

  return stopAt(stop, text, start);
};

const opensBracket = (char: string | undefined) => char === "[" || char === "{";

const closesBracket = (char: string | undefined) => char === "]" || char === "}";

/** A JSON or YAML flow value starting with `[` or `{`, not the marker itself. */
export const isBracketValue = (text: string, start: number): boolean =>
  opensBracket(text[start]) && !text.startsWith(marker, start);

// Past the string that opens at `at`: to its closing quote, or to the line break it can't cross.
const stringEnd = (text: string, at: number): number => {
  const quote = text[at];
  let offset = at + 1;

  for (; offset < text.length && text[offset] !== quote && !isBreak(text[offset]); offset++) {
    if (text[offset] === "\\") offset++;
  }

  return offset;
};

const rememberBracket = (start: number, end: number) => {
  if (end - start > 1024) farBrackets.set(start, end);
};

/** The end of the bracketed value at `start`, quote-aware; an unbalanced one runs to the end. */
export const bracketEnd = (text: string, start: number): number => {
  const known = farBrackets.get(start);

  if (known !== undefined) return known;
  const open: number[] = [];

  for (let at = start; at < text.length; at++) {
    const char = text[at];

    if (char === "\\") at++;
    else if (char === '"' || char === "'") at = stringEnd(text, at);
    else if (opensBracket(char)) {
      const end = farBrackets.get(at);

      if (end === undefined) open.push(at);
      else at = end - 1;
    } else if (closesBracket(char)) {
      const from = open.pop() ?? start;

      rememberBracket(from, at + 1);

      if (open.length === 0) return at + 1;
    }
  }

  for (const from of open) rememberBracket(from, text.length);

  return text.length;
};

const listItem = /-(?=\s|$)/y;

const ends = (text: string, content: number, lineStart: number, indent: number, list: boolean) => {
  const depth = content - lineStart;

  if (depth > indent) return false;

  return !(list && endOf(listItem, text, content) > content);
};

/** A value left empty at a line break, or a YAML block scalar or list, on the lines below. */
export const indentedBlock = (
  text: string,
  indent: number,
  from: number,
  list = false
): Range | undefined => {
  let first = -1;
  let end = from;

  for (let at = from; isBreak(text[at]);) {
    const lineStart = at + (text[at] === "\r" && text[at + 1] === "\n" ? 2 : 1);
    const content = endOf(spaces, text, lineStart);
    const lineStop = nextIndex(lineBreak, text, content);

    if (content < lineStop && ends(text, content, lineStart, indent, list)) break;

    if (content < lineStop && first < 0) first = content;

    if (content < lineStop) end = lineStop;
    at = lineStop;
  }

  return first < 0 ? undefined : { start: first, end };
};

export const indentOf = (text: string, at: number): number => {
  const lineStart = at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;

  return endOf(spaces, text, lineStart) - lineStart;
};

export const recent = (text: string, at: number): string => text.slice(Math.max(0, at - 256), at);

// A backreference by name, an escape, a character class, a named group, or a plain group.
const part = /\\k<(\w+)>|\\.|\[(?:\\.|[^\]\\])*\]|\(\?<([A-Za-z]\w*)>|\((?!\?)/gs;

export type Numbered = {
  readonly source: string;
  /** The number of the group with this name, or -1: `match[-1]` is undefined like an unset group. */
  readonly at: (name: string) => number;
};

/**
 * The same pattern with its group names dropped, and each name's group number: JSC builds a
 * `groups` object per match, which triples the cost of one.
 */
export const numbered = (source: string): Numbered => {
  const numbers = new Map<string, number>();
  let count = 0;

  const plain = source.replace(part, (found, reference?: string, name?: string) => {
    if (reference !== undefined) return `\\${numbers.get(reference) ?? 0}`;

    if (!found.startsWith("(")) return found;
    count++;

    if (name === undefined) return found;
    numbers.set(name, count);

    return "(";
  });

  return { source: plain, at: (name) => numbers.get(name) ?? -1 };
};

/** What a double-quoted shell script reads as, `\"`, `\$`, `` \` `` and `\\` unescaped, and where each part stood. */
export const unescapedIn = (whole: string, start: number, stop: number) => {
  const text = whole.slice(start, stop);
  const offsets: Array<readonly [inner: number, outer: number]> = [[0, start]];
  let plain = "";
  let copied = 0;

  for (const { index } of text.matchAll(/\\[\\"$`]/g)) {
    plain += text.slice(copied, index);
    copied = index + 1;
    offsets.push([plain.length, start + copied]);
  }

  const mapped = (at: number, from: 0 | 1, to: 0 | 1): number => {
    let low = 0;
    let high = offsets.length;

    while (low < high) {
      const middle = (low + high) >> 1;

      if ((offsets[middle]?.[from] ?? 0) <= at) low = middle + 1;
      else high = middle;
    }

    const step = offsets[Math.max(0, low - 1)] ?? [0, start];

    return step[to] + at - step[from];
  };

  return {
    plain: plain + text.slice(copied),
    toOuter: (at: number) => mapped(at, 0, 1),
    toInner: (at: number) => mapped(at, 1, 0),
  };
};

const quoteMarks = /^\$?["']*|["']*$/g;

/**
 * What a script says of a login's password with a blank in it, when its first word ends at `wordEnd`:
 * the password up to that word's last `@`, or nothing. Undefined when the login is one word or in quotes.
 */
export const loginWord = (text: string, { start, end, login }: Range, wordEnd = end) => {
  if (login !== true || wordEnd >= end || !/\s/.test(text.slice(start, end))) return;
  const at = text.slice(start, wordEnd).lastIndexOf("@");

  return at < 0 ? [] : [{ start, end: start + at }];
};

/** The hidden text around the code in it, without the quotes that stay on both sides. */
export const pieces = (
  whole: string,
  span: Span,
  code: ReadonlyArray<Span>
): ReadonlyArray<Span> => {
  const found: Span[] = [];
  let start = span.start;

  for (const { start: stop, end } of [...code, { start: span.end, end: span.end }]) {
    const text = whole.slice(start, stop);
    const inner = code.length === 0 ? text.trimEnd() : text.replace(quoteMarks, "");
    const from = start + (code.length === 0 ? 0 : (/^\$?["']*/.exec(text)?.[0].length ?? 0));

    if (inner.trim() !== "") found.push({ start: from, end: from + inner.length });
    start = Math.max(start, end);
  }

  return found;
};

/** Where a backtick substitution ends: at its first bare backtick, in a quote inside it or not. */
export const backtickEnd = (text: string, from: number, end: number): number => {
  for (let at = text.indexOf("`", from); at >= 0 && at < end; at = text.indexOf("`", at + 1)) {
    let slashes = at;

    while (slashes > from && text[slashes - 1] === "\\") slashes--;

    if ((at - slashes) % 2 === 0) return at;
  }

  return end;
};

// JSON and markup are data, whatever words they hold.
export const data = /^\s*(?:\{\s*["'}]|\[\s*[{["'\d]|<[\w!?/])/;

// What may be code, or a quote or an escape that the range cut open.
export const mayBeCode = (value: string): boolean =>
  /[\s;&|<>()$`]|\\$/.test(value) ||
  (/^["']/.test(value) && (value.length === 1 || value.at(-1) !== value[0]));

// A quote in the code ended the range early: the value goes on after the code.
export const pastCode = (
  text: string,
  hidden: Pick<Range, "start" | "url">,
  after: number,
  end: number
): Span => {
  const part = hidden.url === "last" ? text.slice(after, end).search(/[&#]/) : -1;

  return { start: hidden.start, end: part < 0 ? end : after + part };
};
