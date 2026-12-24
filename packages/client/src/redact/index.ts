/** Secret redaction shared by the Daemon's receiver and every Self-Trace recorder (ENG-754). */
import {
  configSet,
  configSetCredential,
  flag,
  flagCredential,
  netUse,
  netUseCredential,
  secureString,
  secureStringCredential,
} from "./commands.ts";
import {
  bearer,
  bearerCredential,
  bearerKey,
  call,
  callCredential,
  elementCredentials,
  escapedCredentials,
  escapedXml,
  insert,
  insertCredentials,
  isUserinfo,
  login,
  loginCredential,
  netrcCredential,
  oracle,
  oracleCredential,
  sql,
  sqlCredential,
  tuple,
  tupleCredential,
  userinfo,
  userinfoCredential,
  xml,
} from "./forms.ts";
import { sensitive, vendorToken } from "./keys.ts";
import { escapedKey, hasRareEscape, key, pairCredential, separatorOf } from "./pairs.ts";
import {
  credential,
  forgetText,
  marker,
  numbered,
  pemEnd,
  type Range,
  spacedCredential,
  valueEnd,
} from "./scan.ts";
import { scrubUrl, urlToken } from "./urls.ts";

export { sensitive } from "./keys.ts";

export { redactUrls } from "./urls.ts";

// PEM, and SSH2's `---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----`.
const pem = /----[- ]BEGIN[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?[- ]----/;

const spacedLabel =
  /(?:token|secret|auth_token|passwd|vault[ \t]{1,32}login|ENV[ \t]{1,32}NPM_TOKEN)(?=[ \t])/;

// Rules that all start a word, so most characters are passed over with one test.
const word = (...sources: ReadonlyArray<string>): string => String.raw`\b(?:${sources.join("|")})`;

// `$` comes last and always matches at the end, so a null from `exec` means the engine gave up.
const tokenSource = (keySource: string): string =>
  [
    `(?<pem>${pem.source})`,
    `(?<url>${urlToken.source})`,
    `(?<userinfo>${userinfo.source})`,
    word(
      `(?<oracle>${oracle.source})`,
      `(?<netuse>${netUse.source})`,
      `(?<configset>${configSet.source})`,
      `(?<secure>${secureString.source})`
    ),
    `(?<flag>${flag.source})`,
    xml.source,
    escapedXml.source,
    `(?<tuple>${tuple.source})`,
    keySource,
    call.source,
    word(
      login.source,
      `(?<insert>${insert.source})`,
      `(?<sql>${sql.source})`,
      `(?<bearer>${bearer.source})`,
      `(?<spaced>${spacedLabel.source})`
    ),
    `(?<vendor>${vendorToken.source})`,
    "(?<end>$)",
  ].join("|");

/** The scanner's pattern around a key rule; tests pass one that makes the engine give up. */
export const tokensWith = (keySource: string) => {
  const { source, at } = numbered(tokenSource(keySource));

  return {
    pattern: new RegExp(source, "gi"),
    pem: at("pem"),
    url: at("url"),
    userinfo: at("userinfo"),
    oracle: at("oracle"),
    netuse: at("netuse"),
    configset: at("configset"),
    secure: at("secure"),
    flag: at("flag"),
    xml: at("xml"),
    exml: at("exml"),
    tlabel: at("tlabel"),
    kpre: at("kpre"),
    label: at("label"),
    sep: at("sep"),
    call: at("call"),
    login: at("login"),
    insert: at("insert"),
    columns: at("columns"),
    sql: at("sql"),
    bearer: at("bearer"),
    spaced: at("spaced"),
    vendor: at("vendor"),
    end: at("end"),
  };
};

/** The scanner's pattern and the number of each of its groups. */
export type Tokens = ReturnType<typeof tokensWith>;

// Either the word or what follows `=` may be the secret, so the word goes with the key rule's value.
const keyedBearer = (text: string, offset: number): Range | undefined => {
  const word = bearerKey(text, offset);

  if (word === undefined) return;
  const label = text.slice(word.start, word.end).replace(/=+$/, "");

  const value = pairCredential({
    text,
    label,
    before: word.start,
    offset: word.end,
    separator: "=",
  });

  const plain = valueEnd(text, word.end, "assign");

  return { start: word.start, end: Math.max(plain, value?.end ?? word.end) };
};

type Found = { readonly text: string; readonly match: RegExpExecArray; readonly offset: number };

const formRange = ({ text, match, offset }: Found, tokens: Tokens) => {
  const head = match[tokens.tlabel];

  if (head !== undefined) return tupleCredential(text, head, match.index, offset);
  const name = match[tokens.call];

  if (name !== undefined) return callCredential(text, name, offset);

  if (match[tokens.login] !== undefined) return loginCredential(text, offset);

  if (match[tokens.spaced] !== undefined) {
    if (/[./-]/.test(text[match.index - 1] ?? "")) return;

    return spacedCredential(text, offset);
  }

  if (match[tokens.vendor] !== undefined && vendorToken.test(match[0])) {
    return { start: match.index, end: offset };
  }

  if (match[tokens.bearer] !== undefined) {
    return keyedBearer(text, offset) ?? bearerCredential(text, match, offset);
  }

  if (match[tokens.sql] !== undefined) {
    return sqlCredential(text, match, offset) ?? netrcCredential(text, match, offset);
  }
};

const keyRange = (found: Found, tokens: Tokens, label: string): Range | undefined => {
  const { text, match, offset } = found;
  const before = match.index + (match[tokens.kpre]?.length ?? 0);
  const separator = separatorOf(match[tokens.sep]);

  return pairCredential({ text, label, before, offset, separator });
};

const commandRange = (found: Found, tokens: Tokens): Range | undefined => {
  const { text, match, offset } = found;

  if (match[tokens.oracle] !== undefined) return oracleCredential(text, offset);

  if (match[tokens.netuse] !== undefined) return netUseCredential(text, offset);

  if (match[tokens.configset] !== undefined) return configSetCredential(text, offset);

  if (match[tokens.secure] !== undefined) return secureStringCredential(text, offset);
  const name = match[tokens.flag];

  if (name !== undefined) return flagCredential(text, name, match.index, tokens.pattern);
  const label = match[tokens.label];

  return label === undefined ? formRange(found, tokens) : keyRange(found, tokens, label);
};

const secretRange = (text: string, match: RegExpExecArray, tokens: Tokens): Range | undefined => {
  const offset = tokens.pattern.lastIndex;

  if (match[tokens.pem] !== undefined) {
    return { start: match.index, end: pemEnd(text, match.index) };
  }

  if (match[tokens.userinfo] === undefined) return commandRange({ text, match, offset }, tokens);
  const label = match[0].slice(0, -1);

  if (!sensitive(label) && isUserinfo(text, match, offset)) {
    return userinfoCredential(text, match, offset);
  }

  return pairCredential({ text, label, before: match.index, offset, separator: ":" });
};

type Scan = {
  tokens: Tokens;
  chunks: string[] | undefined;
  copied: number;
  /** An element's credentials ahead of the scan, by start: the text between is scanned as usual. */
  readonly ahead: Range[];
  /** Where the rows of the last `INSERT` end. */
  rowsEnd: number;
};

const push = (scan: Scan, kept: string, replaced: string) => {
  scan.chunks ??= [];
  scan.chunks.push(kept, replaced);
};

// The engine gave up at or after `from`: the rest of the text is hidden, not passed through.
// Why the rest, and why the next text gets a fresh pattern: ADR 0094, Storage (ENG-1516).
const failClosed = (text: string, scan: Scan, from: number) => {
  const { pattern } = scan.tokens;

  push(scan, text.slice(scan.copied, Math.max(from, scan.copied)), marker);
  scan.copied = text.length;
  scan.tokens = { ...scan.tokens, pattern: new RegExp(pattern.source, pattern.flags) };
};

const redactUrl = (text: string, match: RegExpExecArray, url: string, scan: Scan) => {
  const safeUrl = scrubUrl(url);

  if (url === safeUrl) return;
  push(scan, text.slice(scan.copied, match.index), safeUrl);
  scan.copied = scan.tokens.pattern.lastIndex;
};

// A range grown over the ones ahead that it runs into, or cut where an element's content follows.
const absorb = (text: string, range: Range, { ahead }: Scan): Range => {
  const next = ahead[0];

  if (next?.whole === true && next.start === range.start) return ahead.shift() ?? range;
  let end = range.end;

  while (ahead[0] !== undefined && ahead[0].start < end) {
    const { after } = ahead[0];

    if (after !== undefined && after > range.start) {
      end = after;
      break;
    }

    end = Math.max(end, ahead.shift()?.end ?? end);
  }

  return end === range.end ? range : (credential(text, range.start, end) ?? range);
};

const redactRange = (text: string, found: Range, scan: Scan) => {
  const range = absorb(text, found, scan);
  const kept = text.slice(scan.copied, range.start);

  push(scan, kept, range.keep === true ? text.slice(range.start, range.end) : marker);
  scan.copied = range.end;
};

// Redact the element credentials that start by `index`; true when that passed `index`.
const catchUp = (text: string, index: number, scan: Scan): boolean => {
  const { ahead } = scan;

  while (ahead[0] !== undefined && ahead[0].start <= index) {
    const range = ahead.shift();

    if (range === undefined || range.end <= scan.copied) continue;
    redactRange(text, { ...range, start: Math.max(range.start, scan.copied) }, scan);
  }

  return scan.copied > index;
};

// Ranges ahead of the scan stay sorted by start: `catchUp` takes them in order.
const addAhead = (scan: Scan, ranges: ReadonlyArray<Range>) => {
  if (ranges.length === 0) return;
  scan.ahead.push(...ranges);
  scan.ahead.sort((a, b) => a.start - b.start);
};

// An `INTO … VALUES` inside rows that were read is part of a value, and reading it again is quadratic.
const redactInsert = (text: string, columns: string, scan: Scan) => {
  const offset = scan.tokens.pattern.lastIndex;

  if (offset < scan.rowsEnd) return;
  const { ranges, end } = insertCredentials(text, columns, offset);

  scan.rowsEnd = end;
  addAhead(scan, ranges);
};

const redactElement = (text: string, match: RegExpExecArray, name: string, scan: Scan) => {
  const { pattern, exml } = scan.tokens;
  const read = match[exml] === undefined ? elementCredentials : escapedCredentials;
  const { ranges, whole } = read(text, name, pattern.lastIndex);

  addAhead(scan, ranges);

  // Not a tag after all: the name may be a key.
  if (!whole) pattern.lastIndex = match.index + 1;
};

const redactMatch = (text: string, match: RegExpExecArray, scan: Scan) => {
  const { tokens } = scan;
  const url = match[tokens.url];

  if (url !== undefined) return redactUrl(text, match, url, scan);
  const element = match[tokens.xml] ?? match[tokens.exml];

  if (element !== undefined) return redactElement(text, match, element, scan);

  if (match[tokens.insert] !== undefined) {
    return redactInsert(text, match[tokens.columns] ?? "", scan);
  }

  const range = secretRange(text, match, tokens);

  if (range === undefined || range.start < scan.copied) return;

  // A value further on, past other fields: what stands between is scanned as usual.
  if (range.later === true) return addAhead(scan, [range]);

  redactRange(text, range, scan);
  tokens.pattern.lastIndex = Math.max(tokens.pattern.lastIndex, scan.copied);
};

const redactTokens = (text: string, scan: Scan): string => {
  scan.tokens.pattern.lastIndex = 0;

  for (;;) {
    const from = scan.tokens.pattern.lastIndex;
    const match = scan.tokens.pattern.exec(text);
    const ended = match?.[scan.tokens.end] !== undefined;
    const passed = catchUp(text, match?.index ?? from, scan);

    if (match === null) failClosed(text, scan, from);
    else if (passed) scan.tokens.pattern.lastIndex = scan.copied;
    else if (!ended) redactMatch(text, match, scan);

    if (ended || scan.copied >= text.length) break;
  }

  return scan.chunks === undefined ? text : scan.chunks.join("") + text.slice(scan.copied);
};

/**
 * `redactText` with a given scanner pattern: the seam for the fail-closed tests (ENG-1516).
 * Returns the pattern to use next, which is a fresh one after a give-up.
 */
export const redactWith = (text: string, tokens: Tokens) => {
  const scan: Scan = { tokens, chunks: undefined, copied: 0, ahead: [], rowsEnd: 0 };

  try {
    return { text: redactTokens(text, scan), tokens: scan.tokens };
  } finally {
    forgetText();
  }
};

let shipped = tokensWith(key.source);

// Made by the first text that needs it.
let shippedRare: Tokens | undefined;

/** Replace every credential in free text with the marker, keeping the text around it. */
export const redactText = (text: string): string => {
  if (hasRareEscape(text)) {
    const redacted = redactWith(text, shippedRare ?? tokensWith(escapedKey.source));

    shippedRare = redacted.tokens;

    return redacted.text;
  }

  const redacted = redactWith(text, shipped);

  shipped = redacted.tokens;

  return redacted.text;
};
