/** Secret redaction shared by the Daemon's receiver and every Self-Trace recorder (ENG-754). */
import {
  configSet,
  configSetCredential,
  flag,
  flagCredential,
  netUse,
  netUseCredential,
} from "./commands.ts";
import {
  bearer,
  bearerCredential,
  bearerKey,
  namesSecret,
  call,
  callCredential,
  netrcCredential,
  sql,
  sqlCredential,
  tuple,
  tupleCredential,
  userinfo,
  userinfoCredential,
  xml,
  xmlCredential,
} from "./forms.ts";
import { sensitive, vendorToken } from "./keys.ts";
import { numbered } from "./numbered.ts";
import { key, pairCredential, separatorOf } from "./pairs.ts";
import { forgetLine, lineEnd, marker, pemEnd, type Range, valueEnd } from "./scan.ts";
import { scrubUrl, urlToken } from "./urls.ts";

export { sensitive } from "./keys.ts";

export { redactUrls } from "./urls.ts";

const pem = /-----BEGIN[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;

// `$` comes last and always matches at the end, so a null from `exec` means the engine gave up.
const tokenSource = (keySource: string): string =>
  [
    `(?<pem>${pem.source})`,
    `(?<url>${urlToken.source})`,
    `(?<userinfo>${userinfo.source})`,
    `(?<netuse>${netUse.source})`,
    `(?<configset>${configSet.source})`,
    `(?<flag>${flag.source})`,
    xml.source,
    `(?<tuple>${tuple.source})`,
    keySource,
    call.source,
    `(?<sql>${sql.source})`,
    `(?<bearer>${bearer.source})`,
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
    netuse: at("netuse"),
    configset: at("configset"),
    flag: at("flag"),
    xml: at("xml"),
    xattrs: at("xattrs"),
    tlabel: at("tlabel"),
    kpre: at("kpre"),
    label: at("label"),
    sep: at("sep"),
    call: at("call"),
    sql: at("sql"),
    bearer: at("bearer"),
    vendor: at("vendor"),
    end: at("end"),
  };
};

/** The scanner's pattern and the number of each of its groups. */
export type Tokens = ReturnType<typeof tokensWith>;

let attributeTokens: Tokens | undefined;

// A value ends at its quote, or with the tag when a `>` inside the value cut the attributes short.
const quotedAttribute = /(?<![\w.:-])([\w.:-]+)(\s*=\s*)(["'])[^]*?(?:\3|(?=>?$))/g;

// A quoted attribute may break lines around `=` or in its value, which the key rule does not read.
const hideNamedAttributes = (attributes: string): string => {
  const valueToo = namesSecret(attributes);

  return attributes.replace(quotedAttribute, (whole: string, name: string, equals: string) =>
    sensitive(name) || (valueToo && /^value$/i.test(name)) ? `${name}${equals}${marker}` : whole
  );
};

const closedValue = /(["'])[^]*?\1/g;

// A `>` inside a quoted value cut the attributes short: where that value really ends.
const cutValueEnd = (text: string, attributes: string, end: number): number => {
  const quote = /["']/.exec(attributes.replace(closedValue, ""))?.[0];

  if (quote === undefined) return end;
  const close = text.indexOf(quote, end);

  return close === -1 ? lineEnd(text, end) : close + 1;
};

// The outer scan is mid-match on its own pattern, so attributes are read with a second one.
const redactAttributes = (attributes: string): string => {
  const hidden = hideNamedAttributes(attributes);
  const redacted = redactWith(hidden, attributeTokens ?? tokensWith(key.source));

  attributeTokens = redacted.tokens;

  return redacted.text;
};

// Any element: the key rule reads an attribute on one line, so only line-broken ones need this.
const brokenAttributes = (
  text: string,
  attributes: string | undefined,
  offset: number
): Range | undefined => {
  if (attributes === undefined || !/[\r\n]/.test(attributes)) return;

  if (hideNamedAttributes(attributes) === attributes) return;
  const end = cutValueEnd(text, attributes, offset + attributes.length);

  return { start: offset, end, replacement: redactAttributes(attributes) };
};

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

// An element's content is hidden and its attributes are scanned, not skipped (V-249).
const elementRange = (
  text: string,
  name: string,
  attributes: string | undefined,
  offset: number
): Range | undefined => {
  const range = xmlCredential(text, name, attributes, offset);

  if (range === undefined) return brokenAttributes(text, attributes, offset);

  if (range.start <= offset + 1) return range;
  const opening = text.slice(offset, range.start);
  const safe = redactAttributes(opening);

  if (safe === opening) return range;
  const content = range.keep === true ? text.slice(range.start, range.end) : marker;

  return { start: offset, end: range.end, replacement: `${safe}${content}` };
};

type Found = { readonly text: string; readonly match: RegExpExecArray; readonly offset: number };

const formRange = ({ text, match, offset }: Found, tokens: Tokens) => {
  const element = match[tokens.xml];

  if (element !== undefined) return elementRange(text, element, match[tokens.xattrs], offset);
  const head = match[tokens.tlabel];

  if (head !== undefined) return tupleCredential(text, head, match.index, offset);
  const name = match[tokens.call];

  if (name !== undefined) return callCredential(text, name, offset);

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

  if (match[tokens.netuse] !== undefined) return netUseCredential(text, offset);

  if (match[tokens.configset] !== undefined) return configSetCredential(text, offset);
  const name = match[tokens.flag];

  if (name !== undefined) return flagCredential(text, name, match.index, tokens.pattern);
  const label = match[tokens.label];

  return label === undefined ? formRange(found, tokens) : keyRange(found, tokens, label);
};

const secretRange = (text: string, match: RegExpExecArray, tokens: Tokens): Range | undefined => {
  const offset = tokens.pattern.lastIndex;

  if (match[tokens.pem] !== undefined) return { start: match.index, end: pemEnd(text, offset) };

  if (match[tokens.userinfo] === undefined) return commandRange({ text, match, offset }, tokens);
  const label = match[0].slice(0, -1);

  if (!sensitive(label)) return userinfoCredential(text, match, offset);

  return pairCredential({ text, label, before: match.index, offset, separator: ":" });
};

type Scan = { tokens: Tokens; chunks: string[] | undefined; copied: number };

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

const replacementOf = (text: string, range: Range): string => {
  if (range.replacement !== undefined) return range.replacement;

  return range.keep === true ? text.slice(range.start, range.end) : marker;
};

const redactMatch = (text: string, match: RegExpExecArray, scan: Scan) => {
  const { tokens } = scan;
  const url = match[tokens.url];

  if (url !== undefined) return redactUrl(text, match, url, scan);
  const range = secretRange(text, match, tokens);

  if (range === undefined || range.start < scan.copied) return;

  push(scan, text.slice(scan.copied, range.start), replacementOf(text, range));
  scan.copied = range.end;
  tokens.pattern.lastIndex = Math.max(tokens.pattern.lastIndex, scan.copied);
};

const redactTokens = (text: string, scan: Scan): string => {
  scan.tokens.pattern.lastIndex = 0;

  for (;;) {
    const from = scan.tokens.pattern.lastIndex;
    const match = scan.tokens.pattern.exec(text);
    const ended = match?.[scan.tokens.end] !== undefined;

    if (match === null) failClosed(text, scan, from);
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
  const scan: Scan = { tokens, chunks: undefined, copied: 0 };

  try {
    return { text: redactTokens(text, scan), tokens: scan.tokens };
  } finally {
    forgetLine();
  }
};

let shipped = tokensWith(key.source);

/** Replace every credential in free text with the marker, keeping the text around it. */
export const redactText = (text: string): string => {
  const redacted = redactWith(text, shipped);

  shipped = redacted.tokens;

  return redacted.text;
};
