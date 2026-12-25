/** Secret redaction shared by the Daemon's receiver and every Self-Trace recorder (ENG-754). */
import {
  configSet,
  configSetCredential,
  flag,
  flagCredential,
  isUserinfo,
  netUse,
  netUseCredential,
  oracle,
  oracleCredentials,
  positional,
  positionalCredentials,
  secureString,
  secureStringCredential,
  userinfo,
  userinfoCredential,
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
  login,
  loginCredential,
  named,
  namedCredential,
  netrcCredential,
  redisAuth,
  redisAuthCredential,
  sql,
  sqlCredential,
  tuple,
  tupleCredential,
  xml,
} from "./forms.ts";
import { keyId, sensitive, vendorToken } from "./keys.ts";
import {
  escapedKey,
  hasRareEscape,
  key,
  pairCredential,
  separatorOf,
  weakCredential,
} from "./pairs.ts";
import {
  credential,
  forgetText,
  keysIn,
  marker,
  numbered,
  openLength,
  pemEnd,
  type Range,
  scanApart,
  type Span,
  spacedCredential,
  valueEnd,
} from "./scan.ts";
import { shellReader, type ShellReader } from "./shell.ts";
import { opensQuotedValue, scrubUrl, urlToken, withoutEmptyValue } from "./urls.ts";

export { sensitive } from "./keys.ts";

export { redactUrls } from "./urls.ts";

// PEM, and SSH2's `---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----`.
const pem = /----[- ]BEGIN[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?[- ]----/;

const spacedLabel =
  /(?:token|secret|auth_token|passwd|passphrase|password|otp|(?:api|access|secret|private|auth)[ _-]key|vault[ \t]{1,32}login|ENV[ \t]{1,32}NPM_TOKEN)(?=[\s(<：])/;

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
      `(?<positional>${positional.source})`,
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
      `(?<auth>${redisAuth.source})`,
      `(?<spaced>${spacedLabel.source})`
    ),
    // Any case here, and any character before it: `keyId` tells the two apart.
    "(?<keyid>(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9]))",
    `(?<vendor>${vendorToken.source})`,
    named.source,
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
    positional: at("positional"),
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
    auth: at("auth"),
    spaced: at("spaced"),
    keyid: at("keyid"),
    vendor: at("vendor"),
    named: at("named"),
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

// A label's word may end another word or a path: `x.token`, `my-secret`.
const spacedRange = (text: string, index: number, offset: number): Range | undefined =>
  /[./-]/.test(text[index - 1] ?? "") ? undefined : spacedCredential(text, offset);

const isKeyId = (text: string, start: number, end: number): boolean =>
  keyId.test(text.slice(Math.max(0, start - 1), end));

const formRange = ({ text, match, offset }: Found, tokens: Tokens) => {
  const head = match[tokens.tlabel];

  if (head !== undefined) return tupleCredential(text, head, match.index, offset);
  const name = match[tokens.call];

  if (name !== undefined) return callCredential(text, name, offset);

  if (match[tokens.login] !== undefined) return loginCredential(text, offset);

  if (match[tokens.spaced] !== undefined) {
    const range = spacedRange(text, match.index, offset);

    // `Access Key [None]: x`: a label's last word may still be a key.
    if (range === undefined) tokens.pattern.lastIndex = match.index + 1;

    return range;
  }

  const label = match[tokens.named];

  if (label !== undefined) {
    const range = namedCredential(text, label, offset);

    // The next part of `my-token` may still start a rule.
    if (range === undefined) tokens.pattern.lastIndex = match.index + 1;

    return range;
  }

  if (match[tokens.auth] !== undefined) return redisAuthCredential(text, match.index, offset);

  const isToken =
    (match[tokens.vendor] !== undefined && vendorToken.test(match[0])) ||
    (match[tokens.keyid] !== undefined && isKeyId(text, match.index, offset));

  if (isToken) return { start: match.index, end: offset };

  if (match[tokens.bearer] !== undefined) {
    return keyedBearer(text, offset) ?? bearerCredential(text, match, offset);
  }

  if (match[tokens.sql] !== undefined) {
    return (
      sqlCredential(text, match, offset) ??
      netrcCredential(text, match, offset) ??
      spacedRange(text, match.index, offset)
    );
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
    const range = userinfoCredential(text, match, offset);

    if (range === undefined) return;

    // A user may be a token itself, and a password may start another rule, as in `bob:<password>@h`.
    const start = vendorToken.test(label) ? match.index : range.start;

    return { ...range, start, later: true, guessed: true };
  }

  return pairCredential({ text, label, before: match.index, offset, separator: ":" });
};

type Scan = {
  tokens: Tokens;
  chunks: string[] | undefined;
  copied: number;
  /** Credentials ahead of the scan, the nearest last: the text between is scanned as usual. */
  readonly ahead: Range[];
  /** Where the last guessed range ends: a match before it is read all the same. */
  guessedEnd: number;
  /** Where the rows of the last `INSERT` end. */
  rowsEnd: number;
  /** What stays hidden of a range that holds code of a command (V-547). */
  readonly shell: ShellReader;
  /** The text is known to be a shell command. */
  readonly command: boolean;
  /** How many more characters may be read again, from inside a match. */
  readonly reread: { left: number };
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

// A range grown over the ones ahead that it runs into, or cut where an element's content follows.
const absorb = (text: string, range: Range, { ahead }: Scan): Range => {
  const next = ahead.at(-1);

  if (next?.whole === true && next.start === range.start) return ahead.pop() ?? range;
  let end = range.end;

  for (let over = next; over !== undefined && over.start < end; over = ahead.at(-1)) {
    const { after } = over;

    if (after !== undefined && after > range.start) {
      end = after;
      break;
    }

    end = Math.max(end, over.end);
    ahead.pop();
  }

  return end === range.end ? range : (credential(text, range.start, end) ?? range);
};

// The nearest range is taken from the end. Not `push(...ranges)`: a long list overflows the stack.
const addAhead = ({ ahead }: Scan, ranges: ReadonlyArray<Range>) => {
  if (ranges.length === 0) return;

  for (const range of ranges) ahead.push(range);
  ahead.sort((a, b) => b.start - a.start);
};

/** The key a value stands under, and whether the value ends with its shell word. */
type Named = { readonly key?: number; readonly word: boolean };

// What is left of a value stands near the scan: only the few ranges before its last part move.
const addValues = ({ ahead }: Scan, values: ReadonlyArray<Span>) => {
  const last = values.at(-1)?.start ?? 0;
  const near: Range[] = values.map((value) => ({ ...value, clipped: true }));

  for (let next = ahead.at(-1); next !== undefined && next.start < last; next = ahead.at(-1)) {
    near.push(next);
    ahead.pop();
  }

  near.sort((a, b) => b.start - a.start);

  for (const range of near) ahead.push(range);
};

// A private key is no code, though the shell splits it into words when nothing quotes it.
const withKeys = (text: string, { start, end }: Range, values: ReadonlyArray<Span>) => {
  const keys = keysIn(text, start, end);

  if (keys.length === 0) return values;
  const joined: Span[] = [];

  for (const span of [...values, ...keys].sort((a, b) => a.start - b.start)) {
    const last = joined.at(-1);

    if (last === undefined || span.start > last.end) joined.push(span);
    else joined[joined.length - 1] = { start: last.start, end: Math.max(last.end, span.end) };
  }

  return joined;
};

// `password: see -----BEGIN PRIVATE KEY-----`: the value ends with its line, the key goes on.
const withKey = (text: string, range: Range): Range => {
  const end = range.keep === true ? 0 : (keysIn(text, range.start, range.end).at(-1)?.end ?? 0);

  return end > range.end ? { ...range, end } : range;
};

/** Hide a range; false when it holds code: the values around that go ahead of the scan (V-547). */
const redactRange = (text: string, found: Range, scan: Scan, named: Named): boolean => {
  if (found.keep !== true && found.clipped !== true) {
    const values = scan.shell({ start: found.start, end: found.end, ...named });

    if (values !== undefined) {
      addValues(scan, withKeys(text, found, values));

      return false;
    }
  }

  const range = found.clipped === true ? found : absorb(text, withKey(text, found), scan);
  const kept = text.slice(scan.copied, range.start);

  push(scan, kept, range.keep === true ? text.slice(range.start, range.end) : marker);
  scan.copied = range.end;

  return true;
};

// Redact the ranges ahead that start by `index`; true when that passed `index`.
const catchUp = (text: string, index: number, scan: Scan): boolean => {
  const { ahead } = scan;

  for (
    let range = ahead.at(-1);
    range !== undefined && range.start <= index;
    range = ahead.at(-1)
  ) {
    ahead.pop();

    if (range.end <= scan.copied) continue;

    if (range.guessed === true) scan.guessedEnd = range.end;
    const rest = { ...range, start: Math.max(range.start, scan.copied) };

    redactRange(text, rest, scan, { word: false });
  }

  return scan.copied > index && index >= scan.guessedEnd;
};

// What `scrubUrl` hid, by what it kept: the text between two markers is found again in the URL.
const hiddenIn = (url: string, safeUrl: string): ReadonlyArray<Span> => {
  const hidden: Span[] = [];
  const kept = safeUrl.split(marker);
  let at = kept[0]?.length ?? 0;

  for (let index = 1; index < kept.length; index++) {
    const part = kept[index] ?? "";
    const last = index === kept.length - 1;
    const next = last ? url.length - part.length : url.indexOf(part, at);

    if (next < at) return [];
    hidden.push({ start: at, end: next });
    at = next + part.length;
  }

  return hidden;
};

const codeInUrl = /[;&|<>()$`]/;

// Code in a URL is read on its own: read again as part of the URL, a list of them was quadratic.
const pushCode = (text: string, end: number, scan: Scan) => {
  const { pattern } = scan.tokens;
  const { lastIndex } = pattern;
  // The `@` and a letter of its host make `https://bob:x` a login.
  const host = /^@[\w[]/.exec(text.slice(end, end + 2))?.[0] ?? "";
  const code = text.slice(scan.copied, end) + host;
  const inner = scanApart(() => redactWith(code, scan.tokens, scan.command, scan.reread));
  const isKept = host !== "" && inner.text.endsWith(host);

  push(scan, isKept ? inner.text.slice(0, -host.length) : inner.text, "");
  scan.copied = end;
  scan.tokens = inner.tokens;
  scan.tokens.pattern.lastIndex = lastIndex;
};

/** Hide a URL's credentials around the code in them; false when none holds code (V-547). */
const redactUrlCode = (text: string, start: number, url: string, safeUrl: string, scan: Scan) => {
  const hidden = hiddenIn(url, safeUrl).map((span) => ({
    start: start + span.start,
    end: start + span.end,
  }));

  const values = hidden.map((span) => {
    const last = span.end === start + url.length;

    return scan.shell({ ...span, word: false, url: last ? "last" : "inside" });
  });

  if (values.every((value) => value === undefined)) return false;
  scan.reread.left -= url.length;

  hidden.forEach((span, index) => {
    push(scan, text.slice(scan.copied, span.start), "");
    scan.copied = span.start;

    for (const value of values[index] ?? [span]) {
      if (value.start > scan.copied) pushCode(text, value.start, scan);
      push(scan, "", marker);
      scan.copied = value.end;
    }

    // Code that goes on past the URL, as in `?token=$(cat x)`, is scanned with the text after it.
    if (span.end === start + url.length) scan.tokens.pattern.lastIndex = scan.copied;
    else if (span.end > scan.copied) pushCode(text, span.end, scan);
  });

  return true;
};

// `https://h/r&&TOKEN='abc'`: the key belongs to the quoted value after it, not to the URL.
const withoutQuotedPair = (text: string, start: number, url: string): string => {
  const quote = text[start + url.length];

  if (!url.endsWith("=") || (quote !== '"' && quote !== "'")) return url;
  const key = text[start - 1] === quote ? null : /(?<=[&;|])\w{1,128}=$/.exec(url.slice(-130));

  return key === null ? url : url.slice(0, -key[0].length);
};

// A URL that starts in a guessed word: what it hides after the word goes ahead of the scan, which reads
// the rest again, so code after the word stays visible (V-547).
const redactRestOfUrl = (start: number, url: string, safeUrl: string, scan: Scan) => {
  const hidden = hiddenIn(url, safeUrl);

  // Where it was hidden is unknown: all of the URL goes.
  const rest = (hidden.length === 0 ? [{ start: 0, end: url.length }] : hidden)
    .map((span) => ({ start: Math.max(start + span.start, scan.copied), end: start + span.end }))
    .filter((span) => span.end > span.start);

  addAhead(scan, rest);
  scan.tokens.pattern.lastIndex = Math.max(scan.copied, start + 1);
};

// An entity's quote is in the URL's match, but for its `;`.
const quoteEntity = /&(?:quot|apos|#0{0,4}3[49]|#x0{0,4}2[27])$/i;

// `https://h/?password='x'` and `https://h/Users(password='x')`: the URL's match ends before the quote.
const quotedValue = (text: string, start: number, url: string): Range | undefined => {
  const at = start + url.length;
  const quote = text.slice(at, at + openLength(text, at));

  // The quote that opened before the URL closes after it.
  if (quote === "" || text.slice(Math.max(0, start - quote.length), start) === quote) return;

  if (!opensQuotedValue(url, text.charAt(at + quote.length))) return;

  return credential(text, at, valueEnd(text, at, "word"));
};

const redactUrl = (text: string, match: RegExpExecArray, found: string, scan: Scan) => {
  const whole = found.replace(quoteEntity, "");
  const quoted = quotedValue(text, match.index, whole);
  const url = withoutQuotedPair(text, match.index, quoted === undefined ? found : whole);

  if (quoted !== undefined) addAhead(scan, [quoted]);
  const safe = scrubUrl(url);
  const safeUrl = quoted === undefined ? safe : withoutEmptyValue(safe);

  scan.tokens.pattern.lastIndex = match.index + url.length;

  if (url === safeUrl) return;

  const inside = scan.ahead.at(-1)?.start ?? text.length;

  // Code in the URL is read apart, past what another rule found in it: that goes ahead with the URL's own.
  if (match.index < scan.copied || (inside < match.index + url.length && codeInUrl.test(url))) {
    return redactRestOfUrl(match.index, url, safeUrl, scan);
  }

  if (codeInUrl.test(url) && redactUrlCode(text, match.index, url, safeUrl, scan)) return;

  push(scan, text.slice(scan.copied, match.index), safeUrl);
  scan.copied = scan.tokens.pattern.lastIndex;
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

  // `<ghp_…>` holds a token, not an element.
  if (vendorToken.test(name)) {
    pattern.lastIndex = match.index + 1;

    return;
  }

  const read = match[exml] === undefined ? elementCredentials : escapedCredentials;
  const { ranges, whole } = read(text, name, pattern.lastIndex);

  addAhead(scan, ranges);

  // Not a tag after all: the name may be a key.
  if (!whole) pattern.lastIndex = match.index + 1;
};

// What is left, after a guessed word, of a value that starts in it.
const pastGuessed = (range: Range | undefined, index: number, scan: Scan): Range | undefined =>
  range !== undefined && index < scan.guessedEnd && range.start < scan.copied
    ? range.end > scan.copied
      ? { ...range, start: scan.copied, keep: false }
      : undefined
    : range;

const redactMatch = (text: string, match: RegExpExecArray, scan: Scan) => {
  const { tokens } = scan;
  const url = match[tokens.url];

  if (url !== undefined) return redactUrl(text, match, url, scan);
  const element = match[tokens.xml] ?? match[tokens.exml];

  if (element !== undefined) return redactElement(text, match, element, scan);

  if (match[tokens.insert] !== undefined) {
    return redactInsert(text, match[tokens.columns] ?? "", scan);
  }

  if (match[tokens.oracle] !== undefined) {
    return addAhead(scan, oracleCredentials(text, match.index, tokens.pattern.lastIndex));
  }

  const command = match[tokens.positional];

  if (command !== undefined) {
    return addAhead(scan, positionalCredentials(text, command, tokens.pattern.lastIndex));
  }

  const range = pastGuessed(secretRange(text, match, tokens), match.index, scan);

  if (range === undefined || range.start < scan.copied) return;

  const first = scan.ahead.at(-1)?.start ?? text.length;

  // A value further on, past other fields or another value: what stands between is scanned as usual.
  if (range.later === true || first < range.start) return addAhead(scan, [range]);

  const { pattern } = tokens;

  const named = {
    key: match.index,
    word:
      match[tokens.flag] !== undefined ||
      (match[tokens.label] !== undefined && separatorOf(match[tokens.sep]) === "="),
  };

  // The code in a value is scanned as usual, from where the value starts.
  pattern.lastIndex = redactRange(text, range, scan, named)
    ? Math.max(pattern.lastIndex, scan.copied)
    : Math.max(match.index + 1, Math.min(pattern.lastIndex, range.start));
};

// Each URL of a glued list is matched to the list's end: enough for any list a person reads, and past
// it the rest of the text is hidden, so a long one stays linear (V-547).
const REREAD_CHARS = 4 * 1024 * 1024;

const redactTokens = (text: string, scan: Scan): string => {
  scan.tokens.pattern.lastIndex = 0;

  for (;;) {
    const from = scan.tokens.pattern.lastIndex;
    const match = scan.tokens.pattern.exec(text);
    const ended = match?.[scan.tokens.end] !== undefined;
    const passed = catchUp(text, match?.index ?? from, scan);

    if (match === null) failClosed(text, scan, from);
    else if (passed) {
      scan.tokens.pattern.lastIndex = scan.copied;
      scan.reread.left -= match[0].length;
    } else if (!ended) redactMatch(text, match, scan);

    if (scan.reread.left < 0) failClosed(text, scan, scan.copied);

    if (ended || scan.copied >= text.length) break;
  }

  return scan.chunks === undefined ? text : scan.chunks.join("") + text.slice(scan.copied);
};

/**
 * `redactText` with a given scanner pattern: the seam for the fail-closed tests (ENG-1516).
 * Returns the pattern to use next, which is a fresh one after a give-up.
 */
export const redactWith = (
  text: string,
  tokens: Tokens,
  command = false,
  reread = { left: REREAD_CHARS }
) => {
  const scan: Scan = {
    tokens,
    chunks: undefined,
    copied: 0,
    ahead: [],
    guessedEnd: 0,
    rowsEnd: 0,
    shell: shellReader(text, command),
    command,
    reread,
  };

  try {
    return { text: redactTokens(text, scan), tokens: scan.tokens };
  } finally {
    forgetText();
  }
};

let shipped = tokensWith(key.source);

// Made by the first text that needs it.
let shippedRare: Tokens | undefined;

const redact = (text: string, command: boolean): string => {
  if (hasRareEscape(text)) {
    const redacted = redactWith(text, shippedRare ?? tokensWith(escapedKey.source), command);

    shippedRare = redacted.tokens;

    return redacted.text;
  }

  const redacted = redactWith(text, shipped, command);

  shipped = redacted.tokens;

  return redacted.text;
};

/**
 * Replace every credential in free text with the marker, keeping the text around it. Code of a shell
 * command stays visible where the text reads as one; in doubt it is hidden with the value.
 */
export const redactText = (text: string): string => redact(text, false);

/**
 * The value of a field named `name`, hidden where text hides it after that name but `sensitive` doesn't
 * know it: a PIN, or a random-looking `seed`, `salt`, `sas` or `bearer`. Undefined when it is none.
 */
export const redactNamed = (name: string, value: string): string | undefined => {
  const range = weakCredential(name, value.trim(), 0);

  return range === undefined || range.keep === true ? undefined : marker;
};

/**
 * `redactText` for a text known to be a shell command: a value ends where the shell ends it, and a
 * substitution in it stays visible, so nothing that runs is hidden from who approves it (V-547).
 */
export const redactCommand = (text: string): string => redact(text, true);
