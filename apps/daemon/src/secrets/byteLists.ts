/**
 * Bytes printed as a list of numbers: `xxd -i` (`0x73, 0x6b`), `od -b` (octal), `od -tu1`, Python's
 * `list(bytes)` or a JSON byte array (decimal). Each is read as the characters its numbers stand for.
 */

export interface ByteList {
  /** One character per byte, and one that no byte has wherever something else is in the way. */
  readonly text: string;
  readonly at: ReadonlyArray<number>;
  readonly until: ReadonlyArray<number>;
}

const TOKEN = /[^\s,;:|>+()[\]{}]+/g;

const OFFSET = /^[0-9a-fA-F]{6,16}$/;

/** Five numbers in a row; text without them holds no list worth reading. */
const LISTED = /(?:(?:0[xX][0-9a-fA-F]{1,2}|\d{1,3})[\s,;:|>+()[\]{}]+){5}/;

const ENDS_IN_NUMBER = /\b(?:\d{1,16}|0[xX][0-9a-fA-F]{1,2})[\s,;:|>+()[\]{}]{0,16}$/;

const BREAK = "\uffff";

const parsers: ReadonlyArray<(token: string) => number> = [
  (token) => (/^0[xX][0-9a-fA-F]{1,2}$/.test(token) ? Number.parseInt(token.slice(2), 16) : -1),
  (token) => (/^[0-3][0-7]{2}$/.test(token) ? Number.parseInt(token, 8) : -1),
  (token) => (/^\d{1,3}$/.test(token) && Number(token) < 256 ? Number(token) : -1),
];

/** What starts a line: a dump's offset is not a byte, nor does it end the list. */
const startsLine = (text: string, at: number) => {
  let before = at - 1;

  while (before >= 0 && /[ \t>|+]/.test(text[before]!)) before--;

  return before < 0 || text[before] === "\n";
};

const readAs = (text: string, byteOf: (token: string) => number): ByteList => {
  const kept: string[] = [];
  const at: number[] = [];
  const until: number[] = [];

  for (const match of text.matchAll(TOKEN)) {
    const byte = byteOf(match[0]);

    if (byte < 0 && OFFSET.test(match[0]) && startsLine(text, match.index)) continue;

    if (byte < 0 && kept.at(-1) === BREAK) continue;
    kept.push(byte < 0 ? BREAK : String.fromCharCode(byte));
    at.push(match.index);
    until.push(match.index + match[0].length);
  }

  return { text: kept.join(""), at, until };
};

/** `text` read as hex, octal and decimal byte lists; none when it holds no list. */
export const byteLists = (text: string): ReadonlyArray<ByteList> =>
  LISTED.test(text) ? parsers.map((parser) => readAs(text, parser)) : [];

/** The same for a text's end, where a list may have only begun; a number cut short is left out. */
export const byteListTails = (text: string): ReadonlyArray<ByteList> => {
  const settled = text.replace(/\b\d[0-9a-fA-FxX]{0,15}$/, "");

  return ENDS_IN_NUMBER.test(settled) ? parsers.map((parser) => readAs(settled, parser)) : [];
};

/** A secret as {@link ByteList} text: one character for each of its UTF-8 bytes. */
export const byteText = (secret: string) => Buffer.from(secret, "utf8").toString("latin1");
