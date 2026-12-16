/** POSIX shell words for a pasted curl command: quotes, `$'…'`, escapes and `\` line continuations. */

/** `$'…'` escapes with a fixed meaning, as bash reads them. */
const ANSI_ESCAPES = new Map([
  ["a", "\x07"],
  ["b", "\b"],
  ["e", "\x1b"],
  ["E", "\x1b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["v", "\v"],
  ["\\", "\\"],
  ["'", "'"],
  ['"', '"'],
  ["?", "?"],
]);

interface Cursor {
  readonly text: string;
  at: number;
}

const single = (cursor: Cursor) => {
  const end = cursor.text.indexOf("'", cursor.at);

  if (end < 0) return undefined;
  const value = cursor.text.slice(cursor.at, end);
  cursor.at = end + 1;

  return value;
};

const encoder = new TextEncoder();

// A leading BOM is part of the word, as bash keeps it.
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

/** `\xHH`, `\nnn`, `\uHHHH` and `\UHHHHHHHH`: the digits, their radix and what they make. */
const NUMERIC = [
  { pattern: /^x([0-9A-Fa-f]{1,2})/, radix: 16, byte: true },
  { pattern: /^([0-7]{1,3})/, radix: 8, byte: true },
  { pattern: /^u([0-9A-Fa-f]{1,4})/, radix: 16, byte: false },
  { pattern: /^U([0-9A-Fa-f]{1,8})/, radix: 16, byte: false },
] as const;

/** Each sequence length's first code point past it and its lead-byte marker, as bash 5's u32toutf8. */
const UTF8_LENGTHS = [
  { below: 0x80, lead: 0x00 },
  { below: 0x800, lead: 0xc0 },
  { below: 0x10000, lead: 0xe0 },
  { below: 0x200000, lead: 0xf0 },
  { below: 0x4000000, lead: 0xf8 },
  { below: 0x80000000, lead: 0xfc },
] as const;

/**
 * bash 4.3+ in a UTF-8 locale writes any `\u`/`\U` value as generalized UTF-8: surrogates and
 * code points past U+10FFFF too, up to 6 bytes; past 0x7FFFFFFF it writes nothing.
 */
const generalizedUtf8 = (code: number): Uint8Array => {
  const length = UTF8_LENGTHS.findIndex(({ below }) => code < below) + 1;

  if (length === 0) return new Uint8Array();

  if (length === 1) return Uint8Array.of(code);
  const bytes = new Uint8Array(length);

  for (let i = length - 1; i > 0; i--) bytes[i] = 0x80 | ((code >>> (6 * (length - 1 - i))) & 0x3f);
  bytes[0] = UTF8_LENGTHS[length - 1]!.lead | (code >>> (6 * (length - 1)));

  return bytes;
};

/** The bytes of one escape after its `\`, and its length; undefined keeps it literal. */
const ansiEscape = (rest: string): { bytes: Uint8Array; length: number } | undefined => {
  const fixed = ANSI_ESCAPES.get(rest[0] ?? "");

  if (fixed !== undefined) return { bytes: encoder.encode(fixed), length: 1 };

  if (rest[0] === "c" && rest.length > 1) {
    const control = rest[1] === "?" ? 0x7f : rest[1]!.toUpperCase().charCodeAt(0) & 0x1f;

    return { bytes: Uint8Array.of(control), length: 2 };
  }

  for (const { pattern, radix, byte } of NUMERIC) {
    const match = pattern.exec(rest);

    if (match === null) continue;
    const code = Number.parseInt(match[1]!, radix);

    const bytes = byte ? Uint8Array.of(code & 0xff) : generalizedUtf8(code);

    return { bytes, length: match[0].length };
  }

  return undefined;
};

/** `$'…'`: escapes may write raw bytes (`\xc3\xa9`), so the value is built as UTF-8. */
const ansi = (cursor: Cursor) => {
  const bytes: Array<number> = [];

  for (; cursor.at < cursor.text.length; cursor.at++) {
    // A whole code point: a surrogate half alone would encode as U+FFFD.
    const char = String.fromCodePoint(cursor.text.codePointAt(cursor.at)!);

    if (char === "'") {
      cursor.at++;

      return utf8.decode(Uint8Array.from(bytes));
    }

    const escape = char === "\\" ? ansiEscape(cursor.text.slice(cursor.at + 1)) : undefined;

    if (escape === undefined) {
      bytes.push(...encoder.encode(char));
      cursor.at += char.length - 1;
    } else {
      bytes.push(...escape.bytes);
      cursor.at += escape.length;
    }
  }

  return undefined;
};

/** Inside double quotes a backslash escapes only `$`, `` ` ``, `"`, `\` and a newline. */
const double = (cursor: Cursor) => {
  let value = "";

  for (; cursor.at < cursor.text.length; cursor.at++) {
    const char = cursor.text[cursor.at]!;

    if (char === '"') {
      cursor.at++;

      return value;
    }

    if (char === "\\" && /[$`"\\\n]/.test(cursor.text[cursor.at + 1] ?? "")) {
      const next = cursor.text[++cursor.at]!;

      if (next !== "\n") value += next;
    } else value += char;
  }

  return undefined;
};

const quoted = (cursor: Cursor, char: string) => {
  if (char === "'") return single(cursor);

  if (char === '"') return double(cursor);
  cursor.at++;

  return ansi(cursor);
};

/** An unquoted `\`: a line continuation joins the lines (undefined); any other character is literal. */
const escaped = (cursor: Cursor) => {
  const continuation = /^\\\r?\n/.exec(cursor.text.slice(cursor.at, cursor.at + 3));

  cursor.at += continuation?.[0].length ?? 2;

  return continuation === null ? (cursor.text[cursor.at - 1] ?? "") : undefined;
};

const opensQuote = (cursor: Cursor, char: string) =>
  char === "'" || char === '"' || (char === "$" && cursor.text[cursor.at + 1] === "'");

/** What the next non-blank piece adds to its word: undefined for a line continuation, null for an open quote. */
const piece = (cursor: Cursor, char: string): string | null | undefined => {
  if (opensQuote(cursor, char)) {
    cursor.at++;

    return quoted(cursor, char) ?? null;
  }

  if (char === "\\") return escaped(cursor);
  cursor.at++;

  return char;
};

/** The words of `text`, or undefined when a quote is left open. */
export const shellWords = (text: string): string[] | undefined => {
  const cursor: Cursor = { text, at: 0 };
  const words: string[] = [];
  let word: string | undefined;

  while (cursor.at < cursor.text.length) {
    const char = cursor.text[cursor.at]!;

    if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
      cursor.at++;
      continue;
    }

    const value = piece(cursor, char);

    if (value === null) return undefined;

    if (value !== undefined) word = (word ?? "") + value;
  }

  if (word !== undefined) words.push(word);

  return words;
};
