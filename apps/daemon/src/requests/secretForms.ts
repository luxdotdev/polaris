/** The forms a known secret may take on the wire or in an echo, for the Send Log and Turn text. */

/** Shorter secrets match only as whole tokens: as a substring they are in ordinary words and hashes. */
export const MIN_SUBSTRING_LENGTH = 6;

/** A secret's whole value in base64, unpadded base64 and base64url. */
export const base64Forms = (secret: string) => {
  const standard = Buffer.from(secret, "utf8").toString("base64");
  const url = Buffer.from(secret, "utf8").toString("base64url");

  return [standard, standard.replace(/=+$/, ""), url];
};

/** A secret's UTF-8 bytes in hex, as `xxd -p` and `od -x`-like tools print them. */
const hexForms = (secret: string) => {
  const hex = Buffer.from(secret, "utf8").toString("hex");

  return [hex, hex.toUpperCase()];
};

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Bytes in RFC 4648 base32, without padding. */
const base32 = (bytes: Buffer) => {
  let out = "";
  let bits = 0;
  let held = 0;

  for (const byte of bytes) {
    held = ((held << 8) | byte) & 0xfff;
    bits += 8;

    for (; bits >= 5; bits -= 5) out += BASE32[(held >> (bits - 5)) & 31];
  }

  return bits > 0 ? out + BASE32[(held << (5 - bits)) & 31] : out;
};

/**
 * The characters a secret alone decides when it is encoded among other bytes, once per offset it
 * can start at in a group of `group` bytes; the characters it shares with its neighbours are left out.
 */
const embedded = (
  secret: string,
  encode: (bytes: Buffer) => string,
  bitsPerChar: number,
  group: number
) => {
  const bytes = Buffer.from(secret, "utf8");

  return Array.from({ length: group }, (_, before) =>
    encode(Buffer.concat([Buffer.alloc(before), bytes])).slice(
      Math.ceil((8 * before) / bitsPerChar),
      Math.floor((8 * (before + bytes.length)) / bitsPerChar)
    )
  );
};

/** A secret in base32, alone and among other bytes, in either case. */
const base32Forms = (secret: string) => {
  const forms = [base32(Buffer.from(secret, "utf8")), ...embedded(secret, base32, 5, 5)];

  return [...forms, ...forms.map((form) => form.toLowerCase())];
};

/**
 * A secret's bytes in hex, base32 or base64, alone or inside a longer encoded value. Literal text,
 * so a wrapped or cut encoding is found without decoding; only for secrets matched as substrings.
 */
export const encodedForms = (secret: string): ReadonlyArray<string> =>
  secret.length < MIN_SUBSTRING_LENGTH
    ? []
    : [
        ...hexForms(secret),
        ...base32Forms(secret),
        ...embedded(secret, (bytes) => bytes.toString("base64"), 6, 3),
        ...embedded(secret, (bytes) => bytes.toString("base64url"), 6, 3),
      ];

/** The engine refuses a pattern somewhere past 1 MB, which one 16 KB secret comes near. */
const MAX_PATTERN_CHARS = 64 * 1024;

/** Global patterns that together match every source, kept in order; a large source is one alone. */
export const patternsOf = (sources: ReadonlyArray<string>): ReadonlyArray<RegExp> => {
  const batches: string[] = [];

  for (const source of sources) {
    const last = batches.at(-1);

    if (last === undefined || last.length + source.length > MAX_PATTERN_CHARS) batches.push(source);
    else batches[batches.length - 1] = `${last}|${source}`;
  }

  return batches.map((source) => new RegExp(source, "g"));
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `n` as `width` hex digits, each letter in either case. */
const hex = (n: number, width: number) =>
  n
    .toString(16)
    .padStart(width, "0")
    .split("")
    .map((digit) => (/[a-f]/.test(digit) ? `[${digit}${digit.toUpperCase()}]` : digit))
    .join("");

const NAMED_ENTITIES = new Map([
  ["'", "&apos;"],
  ['"', "&quot;"],
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
]);

/** Every way one character may be written: literal, percent (once or twice), JSON or HTML escaped. */
const characterPattern = (char: string) => {
  const point = char.codePointAt(0) ?? 0;
  const json = JSON.stringify(char).slice(1, -1);
  const units = Array.from({ length: char.length }, (_, i) => char.charCodeAt(i));

  const forms = [
    escapeRegExp(char),
    [...Buffer.from(char, "utf8")].map((byte) => `%(?:25)?${hex(byte, 2)}`).join(""),
    units.map((unit) => `\\\\u${hex(unit, 4)}`).join(""),
    `&#0*${point};`,
    `&#[xX]0*${hex(point, 1)};`,
    ...(json.length === 2 ? [escapeRegExp(json)] : []),
    ...(char === "/" ? ["\\\\/"] : []),
    ...(char === " " ? ["\\+"] : []),
    ...(NAMED_ENTITIES.has(char) ? [NAMED_ENTITIES.get(char)] : []),
  ];

  return `(?:${forms.join("|")})`;
};

/** Characters with a form that starts like another's, so each one multiplies backtracking. */
const AMBIGUOUS = /[%\\&]/g;

const MAX_AMBIGUOUS = 3;

const strictPercent = (text: string) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );

const unicodeEscape = (unit: string) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`;

const jsonForm = (text: string) => JSON.stringify(text).slice(1, -1);

const htmlForms = (text: string) => [
  Array.from(text, (char) => `&#${char.codePointAt(0)};`).join(""),
  Array.from(text, (char) => `&#x${char.codePointAt(0)?.toString(16)};`).join(""),
  Array.from(text, (char) => NAMED_ENTITIES.get(char) ?? char).join(""),
  text.replaceAll("&", "&amp;").replaceAll("'", "&#39;").replaceAll('"', "&#34;"),
];

/** Whole-value forms, for a secret too ambiguous for the per-character pattern. */
export const enumeratedForms = (secret: string) => {
  const percent = [encodeURIComponent(secret), strictPercent(secret), encodeURI(secret)];
  const json = jsonForm(secret);

  return [secret, ...percent, ...percent.map(encodeURIComponent)]
    .flatMap((form) => [
      form,
      form.replace(/%20/g, "+"),
      form.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
    ])
    .concat(json, json.replaceAll("/", "\\/"), json.replace(/[\u0080-\uffff]/g, unicodeEscape))
    .concat(htmlForms(secret));
};

/** One secret as it may reach the wire or an echo, matched in linear time. */
const onePattern = (secret: string) => {
  const literal = [...new Set(base64Forms(secret))].map(escapeRegExp);

  // Whole code points, so a character outside the BMP keeps both its UTF-16 units together.
  const characters =
    (secret.match(AMBIGUOUS)?.length ?? 0) <= MAX_AMBIGUOUS
      ? [Array.from(secret, characterPattern).join("")]
      : [...new Set(enumeratedForms(secret))].map(escapeRegExp);

  return new RegExp([...characters, ...literal].join("|"), "g");
};

/**
 * Patterns for every secret, longest first: any mix of literal, percent-encoded, JSON- or
 * HTML-escaped characters, or the whole value in base64. Applied in order, like the old split.
 */
export const secretPatterns = (secrets: ReadonlyArray<string>): ReadonlyArray<RegExp> =>
  [...new Set(secrets.filter((secret) => secret !== ""))]
    .sort((a, b) => b.length - a.length)
    .map(onePattern);
