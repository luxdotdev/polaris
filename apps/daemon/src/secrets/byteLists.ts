/**
 * A secret's bytes printed as numbers: `xxd -i`, `od` and `hexdump` in any integer format, Python's
 * `list(bytes)`, `bytes.hex(":")` or a JSON byte array. One reader takes every run of numbers in
 * hex, octal and decimal; a number's size gives its width, and words are read in both byte orders.
 */
import { Predicate } from "effect";

export interface Range {
  readonly start: number;
  readonly end: number;
}

/** The end of a text as bytes: one character per byte, and the number each came from. */
export interface ByteTail {
  readonly text: string;
  readonly at: ReadonlyArray<number>;
  readonly until: ReadonlyArray<number>;
}

interface NumberToken extends Range {
  /** Its digits, without a `0x` or `0o` prefix or a sign. */
  readonly digits: string;
  /** 16 or 8 when a prefix says so. */
  readonly base: number | null;
  readonly negative: boolean;
  /** Whether it may be a dump line's offset rather than bytes. */
  readonly offset: boolean;
  /** Whether a word stands between it and the number before. */
  readonly first: boolean;
}

const NUMBER = /(?<![0-9A-Za-z])(?:0([xXoO]))?([0-9a-fA-F]+)(?![0-9A-Za-z])/g;

/** What a list ends in while its next number is still arriving. */
const OPEN_NUMBER = /^(?:0[xXoO])?[0-9a-fA-F]*$/;

/** Lists of fewer bytes hold no secret that is matched inside other text. */
const MIN_BYTES = 6;

/** The widest number a dump prints, in bytes. */
const MAX_WORD = 8;

/** As many digits as a double holds exactly. */
const EXACT_DIGITS = 15;

/** The digits of the widest octal word, the longest a number of {@link MAX_WORD} bytes has. */
const MAX_DIGITS = 22;

/** Stands for a byte no secret has, wherever a list is interrupted. */
const BREAK = 0;

const isWordCode = (code: number) =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

const hasWord = (text: string, from: number, to: number) => {
  for (let i = from; i < to; i++) if (isWordCode(text.charCodeAt(i))) return true;

  return false;
};

/** Whether only marks another tool adds (`> `, `+ `) stand between `at` and its line's start. */
const startsLine = (text: string, at: number, from: number) => {
  let before = at - 1;

  while (before >= from && /[ \t>|+#*-]/.test(text[before]!)) before--;

  return before < 0 || text[before] === "\n";
};

const BEFORE_SIGN = /[\s,;:([{"']/;

/** Whether the `-` before a number at `start` is its sign, not a mark between two numbers. */
const isNegative = (text: string, start: number) =>
  text[start - 1] === "-" && (start === 1 || BEFORE_SIGN.test(text[start - 2]!));

/** Every number in `text`, in order. */
const numbersIn = (text: string): ReadonlyArray<NumberToken> => {
  const tokens: Array<NumberToken> = [];
  let last = 0;

  for (const match of text.matchAll(NUMBER)) {
    const [whole, prefix, digits = ""] = match;
    const start = match.index;
    const negative = isNegative(text, start);

    tokens.push({
      start: negative ? start - 1 : start,
      end: start + whole.length,
      digits,
      base: prefix === undefined ? null : prefix.toLowerCase() === "x" ? 16 : 8,
      negative,
      offset:
        prefix === undefined &&
        digits.length >= 6 &&
        digits.length <= 16 &&
        startsLine(text, start, last),
      first: tokens.length === 0 || hasWord(text, last, start),
    });
    last = start + whole.length;
  }

  return tokens;
};

/** The most bytes a number can stand for, in any base. */
const mostBytes = ({ digits }: NumberToken) => Math.max(MAX_WORD, (digits.length + 1) >> 1);

/** The numbers of every list long enough to hold a secret. */
const inLists = (tokens: ReadonlyArray<NumberToken>) => {
  const kept: Array<NumberToken> = [];
  let from = 0;
  let bytes = 0;

  for (let i = 0; i < tokens.length; i++) {
    bytes += (tokens[i]!.digits.length + 1) >> 1;

    if (i + 1 < tokens.length && !tokens[i + 1]!.first) continue;

    if (bytes >= MIN_BYTES) for (let at = from; at <= i; at++) kept.push(tokens[at]!);
    from = i + 1;
    bytes = 0;
  }

  return kept;
};

/** Appends a number's bytes to `out` from `at`, the highest first; returns where they end. */
type Writer = (token: NumberToken, out: Uint8Array, at: number) => number;

const interrupted: Writer = (_token, out, at) => {
  out[at] = BREAK;

  return at + 1;
};

const writeHex: Writer = (token, out, at) => {
  const { digits, base } = token;

  if (base === 8) return interrupted(token, out, at);
  let to = at;

  // An odd digit is the low half of a byte whose zero was left out.
  for (let i = -(digits.length % 2); i < digits.length; i += 2)
    out[to++] = Number.parseInt(digits.slice(Math.max(0, i), i + 2), 16);

  return to;
};

/** `value` in as few bytes as hold it: a word that ends in the secret has no zero byte to lose. */
const writeValue = (value: number | bigint, out: Uint8Array, at: number) => {
  const bytes: Array<number> = [];

  if (Predicate.isNumber(value))
    for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) bytes.push(rest % 256);
  else for (let rest = value; rest > 0n; rest >>= 8n) bytes.push(Number(rest & 255n));

  if (bytes.length === 0) bytes.push(BREAK);

  // Wider than any word, so it isn't one.
  if (bytes.length > MAX_WORD) bytes.splice(0, bytes.length, BREAK);

  for (let i = bytes.length - 1; i >= 0; i--) out[at + bytes.length - 1 - i] = bytes[i]!;

  return at + bytes.length;
};

const writeOctal: Writer = (token, out, at) => {
  const { digits, base } = token;

  if (base === 16 || digits.length > MAX_DIGITS || !/^[0-7]+$/.test(digits))
    return interrupted(token, out, at);

  return writeValue(
    digits.length <= EXACT_DIGITS ? Number.parseInt(digits, 8) : BigInt(`0o${digits}`),
    out,
    at
  );
};

const isDecimal = ({ digits, base }: NumberToken) =>
  base === null && digits.length <= MAX_DIGITS && /^\d+$/.test(digits);

const writeDecimal: Writer = (token, out, at) =>
  isDecimal(token)
    ? writeValue(
        token.digits.length <= EXACT_DIGITS ? Number(token.digits) : BigInt(token.digits),
        out,
        at
      )
    : interrupted(token, out, at);

/** A signed word (`od -t d4`): a negative one is its two's complement in the narrowest width. */
const writeSigned: Writer = (token, out, at) => {
  if (!token.negative || !isDecimal(token)) return writeDecimal(token, out, at);
  const size = BigInt(token.digits);
  const width = [8n, 16n, 32n, 64n].find((bits) => size <= 1n << (bits - 1n));

  return width === undefined
    ? interrupted(token, out, at)
    : writeValue((1n << width) - size, out, at);
};

/** A list read one way: its bytes as latin1 text, and which number each came from. */
interface Reading {
  readonly text: string;
  readonly tokens: ReadonlyArray<NumberToken>;
  readonly tokenOf: Uint32Array;
}

const readAs = (
  tokens: ReadonlyArray<NumberToken>,
  capacity: number,
  write: Writer,
  { swapped, offsets }: { readonly swapped: boolean; readonly offsets: boolean }
): Reading => {
  const out = Buffer.allocUnsafe(capacity);
  const tokenOf = new Uint32Array(capacity);
  let end = 0;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const start = end;

    if (token.first) out[end++] = BREAK;

    if (!offsets || !token.offset) {
      const from = end;
      end = write(token, out, from);

      if (swapped && end - from <= MAX_WORD) out.subarray(from, end).reverse();
    }

    tokenOf.fill(i, start, end);
  }

  return { text: out.toString("latin1", 0, end), tokens, tokenOf };
};

/** Every way the numbers may spell bytes: each base, both byte orders, with and without offsets. */
const readings = (tokens: ReadonlyArray<NumberToken>): ReadonlyArray<Reading> => {
  if (tokens.length === 0) return [];
  const capacity = tokens.reduce((sum, token) => sum + mostBytes(token) + 1, 0);
  const writers = [writeHex, writeOctal, writeDecimal];

  if (tokens.some((token) => token.negative)) writers.push(writeSigned);
  const offsets = tokens.some((token) => token.offset) ? [false, true] : [false];
  // Numbers of one byte read the same in either order.
  const orders = tokens.some((token) => token.digits.length > 2) ? [false, true] : [false];

  return writers.flatMap((write) =>
    orders.flatMap((swapped) =>
      offsets.map((skip) => readAs(tokens, capacity, write, { swapped, offsets: skip }))
    )
  );
};

/** Where lists of numbers in `text` spell one of `secrets` ({@link byteText}), whole numbers each. */
export const byteListRanges = (
  text: string,
  secrets: ReadonlyArray<string>
): ReadonlyArray<Range> => {
  if (secrets.length === 0) return [];
  const ranges: Array<Range> = [];

  for (const { text: bytes, tokens, tokenOf } of readings(inLists(numbersIn(text))))
    for (const secret of secrets)
      for (let at = bytes.indexOf(secret); at >= 0; at = bytes.indexOf(secret, at + secret.length))
        ranges.push({
          start: tokens[tokenOf[at]!]!.start,
          end: tokens[tokenOf[at + secret.length - 1]!]!.end,
        });

  return ranges;
};

/** Where the last word of `text` starts, or its end when it doesn't end in one. */
const lastWord = (text: string) => {
  let start = text.length;

  while (start > 0 && isWordCode(text.charCodeAt(start - 1))) start--;

  return start;
};

/** The list `text` ends in, read every way; a number that may still grow is left out. */
export const byteListTails = (text: string): ReadonlyArray<ByteTail> => {
  const cut = lastWord(text);

  if (!OPEN_NUMBER.test(text.slice(cut))) return [];
  const tokens = numbersIn(text.slice(0, cut));
  const last = tokens.at(-1);

  if (last === undefined || hasWord(text, last.end, cut)) return [];
  const list = tokens.slice(tokens.findLastIndex((token) => token.first));

  return readings(list).map(({ text: bytes, tokenOf }) => {
    const from = Array.from(bytes, (_, i) => list[tokenOf[i]!]!);

    return {
      text: bytes,
      at: from.map((token) => token.start),
      until: from.map((token) => token.end),
    };
  });
};

/** A secret as {@link byteListRanges} looks for it: one character for each of its UTF-8 bytes. */
export const byteText = (secret: string) => Buffer.from(secret, "utf8").toString("latin1");
