/** Credentials in fixed forms: userinfo, XML elements and their attributes, Bearer tokens, SQL, calls and tuples. */
import { sensitive, vendorToken } from "./keys.ts";
import {
  closeOf,
  credential,
  endOf,
  isQuote,
  lineEnd,
  marker,
  nextIndex,
  nextQuote,
  opaqueCredential,
  openLength,
  type Range,
  recent,
  scanApart,
  singleAuthCredential,
  spacedCredential,
  spacedGap,
  spaces,
  valueEnd,
} from "./scan.ts";

// `//user:pass@host` and scheme-less `user:pass@host`, which `isUserinfo` tells from `to:bob@host`.
export const userinfo =
  /(?:(?<![\w.:/@-])\/\/[^\s/?#@:]{0,256}:|(?:(?<![\w.:/@-])|(?<=\bmailto:))[\w.-]{1,256}:(?=[^\s@/?#:]{1,256}@[\w[-]))/;

// `[2001:db8::7]` and `[fe80::1%en0]`: a colon after the first group tells it from `[12]` or `[abc]`.
const ipv6 = String.raw`\[(?=[\da-fA-F]{0,4}:)[\da-fA-F:.]{2,45}(?:%[\w.~-]{1,64})?\]`;

const userinfoHost = new RegExp(
  String.raw`[^\s@/?#:]{1,256}@(?:[\w-]+(?:\.[\w-]+)*|${ipv6})(?::\d|\/)`,
  "y"
);

// A command or driver message whose argument is a login at a host.
const connects =
  /(?:\b(?:ssh|scp|sftp|rsync|s?ftp|telnet|curl|wget|connect(?:ed|ing|ion)?)\b[^\r\n;|]*[\s'"(=]|\bmailto:)$/i;

const addressLabel = /^(?:to|from|cc|bcc|by|user|email|mail|mailto|author|contact|login|account)$/i;

// Right after one of these, `user:` is a login too.
const loginNext =
  /\b(?:ssh|scp|sftp|rsync|s?ftp|telnet|curl|wget)(?:[^\S\r\n]+-[\w-]+(?:[^\S\r\n]+\w+)?)*[^\S\r\n]+["']?$/;

// Labels of an address, a package or a record, whose `label:word@host` is no login.
const recordLabel =
  /^(?:to|from|cc|bcc|by|user|e?mail|mailto|author|contact|login|account|reply-to|sender|recipient|owner|assignee|reviewer|maintainer|sips?|xmpp|acct|name|id|[\w.-]{0,64}[-_.](?:by|id|to|from|email|name)|npm|jsr|workspace|patch|link|file|catalog|git|github|gitlab|image|tag|ref|branch|version|v?\d[\w.-]*)$/i;

const octet = String.raw`(?:25[0-5]|2[0-4]\d|1?\d?\d)`;

const address = String.raw`${octet}(?:\.${octet}){3}(?!\.?[\w@=(-])|\[[\da-fA-F:.]{2,45}\]|${ipv6}`;

// A password and a host: letters and digits, or a symbol, before an address or a name that is no digest
// or version.
const loginAhead = new RegExp(
  String.raw`(?=[^\s@/?#:]{6,256}@)(?=[^\s@\d]{0,256}(?:\d|[!$%^&*~+]))(?=[^\s@A-Za-z]{0,256}[A-Za-z])[^\s@/?#:"'\x60<>,;(){}[\]]{6,256}@(?:${address}|(?!sha\d|latest\b|next\b|canary\b)[A-Za-z][\w-]{0,63}(?:\.[\w-]{1,63}){0,8}(?![\w@=(]))`,
  "y"
);

// A password without a letter: longer than a port, before an address or a name with a dot in it.
const digitsAhead = new RegExp(
  String.raw`[\d!$%^&*~+]{6,256}@(?:${address}|[A-Za-z][\w-]{0,63}(?:\.[\w-]{1,63}){1,8}(?![\w@=(]))`,
  "y"
);

// Labels of a number: `ts:1734567890@node.local`.
const numberLabel =
  /(?:^|[-_.])(?:at|build|count|date|epoch|job|line|offset|order|pid|port|pr|rev|revision|run|seq|size|time|timestamp|ts|uid|gid)$/i;

/** Whether `label:` starts a `user:password@host` with nothing else to say so (V-260). */
export const isPlainLogin = (label: string, text: string, offset: number): boolean =>
  !recordLabel.test(label) &&
  (endOf(loginAhead, text, offset) > offset ||
    (!numberLabel.test(label) && endOf(digitsAhead, text, offset) > offset));

// `a:b@c.d/e`: one character is a placeholder, not a password.
const placeholder = new RegExp(String.raw`[A-Za-z]@(?:[\w.-]+|${ipv6})\/`, "y");

// `node:20-alpine@sha256:0a1b…`: an image's tag and digest.
const imageDigest = /[\w.-]{1,128}@sha(?:256|512):[0-9a-f]{8,}/y;

const hostAhead = new RegExp(
  String.raw`[^\s@/?#:]{1,256}@(?=[A-Za-z]|\d{1,3}\.\d{1,3}\.|${ipv6})`,
  "y"
);

/** Whether a `userinfo` match is a login: a port or path follows its host, or a command connects to it. */
export const isUserinfo = (text: string, match: RegExpExecArray, offset: number): boolean => {
  if (match[0].startsWith("//")) return true;

  if (endOf(imageDigest, text, offset) > offset) return false;

  if (endOf(userinfoHost, text, offset) > offset) {
    return endOf(placeholder, text, offset) === offset;
  }

  if (isPlainLogin(match[0].slice(0, -1), text, offset)) return true;

  if (endOf(hostAhead, text, offset) === offset) return false;
  const named = addressLabel.test(match[0].slice(0, -1));

  return (named ? loginNext : connects).test(recent(text, match.index));
};

// `sqlplus scott/tiger@db` and `jdbc:oracle:thin:scott/tiger@//h`: the match ends after the user's `/`.
// A tool's name after a blank and `-` is a flag, not a new start: `rman -rman …` was quadratic (V-557).
export const oracle =
  /(?:\bjdbc:oracle:\w{1,16}:(?=[^\s@/]{1,128}\/[^\s@]{1,256}@)|(?<![^\S\r\n]-)\b(?:sqlplus|sqlldr|expdp|impdp|rman)(?:[^\S\r\n]+(?:-\w{1,16}|target)){0,64}[^\S\r\n]+(?:(?:\\{0,7}["'])?userid=)?)(?:\\{0,7}["'])?[\w$#.-]{1,128}\//;

const oraclePassword = /[^\s"']{1,256}(?=@)|[^\s"'@]{1,256}/y;

const oracleQuote = /\\{0,7}["'](?=(?:userid=)?[\w$#.-]{1,128}\/$)/i;

// The last `@` and a service; an `@` before other text is part of the password.
const oracleService = /@[^\s@]*(?:\s{1,16}as\s{1,16}\w{1,16})?$/i;

// `'scott/ti ger@db'`: the password goes on to the last `@` in the quotes, blanks and all (V-260).
const quotedOracle = (text: string, index: number, offset: number): Range | undefined => {
  const quote = oracleQuote.exec(text.slice(index, offset));

  if (quote === null) return;
  const start = index + quote.index;
  const close = closeOf(text, start, false);
  const end = close > start ? close - quote[0].length : lineEnd(text, offset);
  const at = text.slice(offset, end).search(oracleService);

  return credential(text, offset, at < 0 ? end : offset + at);
};

/** The password of an `oracle` match, which runs from `index` to `offset`. */
export const oracleCredential = (
  text: string,
  index: number,
  offset: number
): Range | undefined => {
  if (openLength(text, offset) === 0) {
    return (
      quotedOracle(text, index, offset) ??
      credential(text, offset, endOf(oraclePassword, text, offset))
    );
  }

  const close = closeOf(text, offset, false);

  return credential(text, offset, close > offset ? close : lineEnd(text, offset));
};

// `<password>`, `<wsse:Password Type="…">`, `<input value="…">`: the match ends after the name.
export const xml = /<(?:[\w.-]{1,64}:)?(?<xml>[\w.-]{1,64})(?=[\s>]|\\+[nrt])/;

// `&lt;password&gt;` and Go's `\u003cpassword\u003e`: the same element, escaped (V-249).
export const escapedXml =
  /(?:&(?:amp;){0,3}lt;|\\{1,8}u003c)(?:[\w.-]{1,64}:)?(?<exml>[\w.-]{1,64})(?=\s|&(?:amp;){0,3}gt;|\\{1,8}u003e|\\+[nrt])/;

export const sql =
  /\b(?:PASSWORD(?=[^\S\r\n])|IDENTIFIED\s{1,16}(?:BY|(?:WITH|VIA)\s{1,16}["'`]?\w{1,64}["'`]?\s{1,16}(?:BY|AS|USING))(?:\s{1,16}PASSWORD)?(?=\s))/;

/** `INTO users (email, password) VALUES`: the match ends before the first row. */
export const insert =
  /\bINTO\s{1,16}[\w.$"`[\]]{1,128}\s{0,16}\((?<columns>[^()]{1,1024})\)\s{0,16}VALUES\s{0,16}(?=\()/;

export const bearer = /\b(?:Bearer|Basic)(?=[^\S\r\n]+[A-Za-z0-9+/_=.~-])/i;

// A dotted name as one character class: a repeated group overflowed the regex stack (ENG-1516).
export const call = /(?<call>(?<![\w.$])[A-Za-z_$][\w$.]*)\(\s{0,64}(?=\\*["'`])/;

const loginName = String.raw`(?:auth|log_?in|sign_?in|authenticate|(?:set|http)?_?basic_?auth|PSCredential|NetworkCredential)`;

/** `login(user, "x")`: `auth` and `signIn` need a user's name first; `call` finds the quoted ones. */
export const login = new RegExp(
  String.raw`(?<login>(?<![\w$])${loginName})\(\s{0,64}(?=(?:(?<!(?<![\w$])(?:auth|sign_?in)\(\s{0,64})[\w$.]{1,128}|[\w$.]{0,64}(?:user|name|email|account|login)\w{0,32})\s{0,64},\s{0,64}\\*["'\x60])`
);

// The quote's backslashes are read from the start of their run only (V-255).
export const tuple =
  /(?<tq>(?<!\\)\\*["'])(?<tlabel>[\w.-]{1,128})\k<tq>[^\S\r\n]*,[^\S\r\n]*(?=\k<tq>)/;

export const userinfoCredential = (text: string, match: RegExpExecArray, offset: number) => {
  const password = match[0].startsWith("//") ? /[^\s@/?#]{1,256}@/y : /[^\s@/?#:]{1,256}@/y;
  const end = endOf(password, text, offset);

  return end > offset ? credential(text, offset, end - 1) : undefined;
};

const closingTag = /<\/[^\S\r\n]*(?:[\w.-]{1,64}:)?([\w.-]{1,64})/g;

// The element's own closer, any case or spacing; else the first closer; else the line's end.
const elementEnd = (text: string, name: string, offset: number): number => {
  const window = text.slice(offset, offset + 1024);
  let first = -1;

  for (const closer of window.matchAll(closingTag)) {
    if (closer[1]?.toLowerCase() === name.toLowerCase()) return offset + closer.index;

    if (first < 0) first = offset + closer.index;
  }

  return first < 0 ? lineEnd(text, offset) : first;
};

const hasCloser = (text: string, name: string, from: number, to: number): boolean =>
  [...text.slice(from, Math.min(to, from + 1024)).matchAll(closingTag)].some(
    (closer) => closer[1]?.toLowerCase() === name.toLowerCase()
  );

type Attribute = {
  /** Lowercase and without its namespace prefix: `value` for `x:Value`. */
  readonly local: string;
  readonly name: string;
  /** The value with its quotes. */
  readonly start: number;
  readonly end: number;
  /** The value without its quotes, or the start of a long one. */
  readonly text: string;
};

type Tag = {
  readonly attributes: ReadonlyArray<Attribute>;
  /** Where the tag's `>` is; undefined when the text is not a whole tag. */
  readonly close: number | undefined;
};

// What a tag may hold outside its quoted values, which bounds the work a stray `<` costs.
const MAX_MARKUP = 1024;

const markup = /[^<>=]{0,1024}/y;

const nameCharacter = /[\w.:-]/;

// The name that ends at `stop`, but for blanks, and starts no earlier than `from`.
const attributeName = (text: string, from: number, stop: number): string => {
  let end = stop;

  while (end > from && /\s/.test(text[end - 1] ?? "")) end--;
  let start = end;

  while (start > from && nameCharacter.test(text[start - 1] ?? "")) start--;
  const name = text.slice(start, end);

  // `\nvalue=` in escaped text: the `n` belongs to the escape, not the name.
  return text[start - 1] === "\\" ? name.replace(/^[nrt]/, "") : name;
};

const attributeNames = new Map<string, boolean>();

// Markup repeats a few attribute names, and `sensitive` costs more than the scan around it.
const isSensitiveAttribute = (name: string): boolean => {
  const known = attributeNames.get(name);

  if (known !== undefined) return known;

  if (attributeNames.size >= 512) attributeNames.clear();
  const found = sensitive(name);

  if (name.length <= 64) attributeNames.set(name, found);

  return found;
};

const attributeGap = /\s{0,1024}/y;

const attributeQuote = /\\{0,7}["']/y;

// In escaped text, a `\n` before a blank or more markup ends the value like a real line break.
const bareValue = /(?:[^\s<>\\]|\\(?!\\{0,8}[nrt](?:[\s\\<>/]|$))){0,1024}/y;

type Value = Pick<Attribute, "start" | "end" | "text"> & {
  /** Where the tag goes on. */
  readonly next: number;
  /** What it takes from `MAX_MARKUP`: a quoted value is found by its closing quote, not read. */
  readonly cost: number;
};

// A quote that never closes, or closes past the element's own closing tag: the value ends with the tag.
const cutValue = (text: string, start: number, open: number): Value => {
  const close = text.slice(open, open + MAX_MARKUP).indexOf(">");
  const next = close < 0 ? lineEnd(text, open) : open + close;

  return {
    start,
    end: lineEnd(text, next),
    text: text.slice(open, next).slice(0, 128),
    next,
    cost: 0,
  };
};

const attributeValue = (text: string, element: string, start: number): Value => {
  const open = endOf(attributeQuote, text, start);

  if (open === start) {
    const word = endOf(bareValue, text, start);
    const end = text[word - 1] === "/" && text[word] === ">" ? word - 1 : word;

    return { start, end, text: text.slice(start, end), next: end, cost: end - start };
  }

  const quote = text.slice(start, open);
  const close = nextQuote(text, quote, open);

  if (close < 0) return cutValue(text, start, open);
  const inner = text.slice(open, close);
  const bracket = inner.slice(0, MAX_MARKUP).indexOf(">");

  if (bracket >= 0 && hasCloser(text, element, open + bracket, close)) {
    return cutValue(text, start, open);
  }

  const end = close + quote.length;

  return { start, end, text: inner.slice(0, 128), next: end, cost: 0 };
};

/** Read a tag from after its name to the `>` that closes it, past any `>` inside a quoted value. */
const scanTag = (text: string, element: string, offset: number): Tag => {
  const attributes: Attribute[] = [];

  for (let at = offset, left = MAX_MARKUP; left > 0;) {
    const stop = endOf(markup, text, at);

    if (text[stop] === ">") return { attributes, close: stop };

    if (text[stop] !== "=") break;
    const name = attributeName(text, at, stop);
    left -= stop + 1 - at;
    at = stop + 1;

    if (name === "") continue;
    const { next, cost, ...value } = attributeValue(text, element, endOf(attributeGap, text, at));
    const local = name.slice(name.lastIndexOf(":") + 1).toLowerCase();

    attributes.push({ name, local, ...value });
    left -= cost;
    at = next;
  }

  return { attributes, close: undefined };
};

// `key={item.token}` is code: it names a variable, not a credential.
const namesSecret = ({ text }: Attribute): boolean => !text.startsWith("{") && sensitive(text);

// `name="password"` or `key="token"`, wherever it stands: the `value` or the content is the secret.
const isSecretName = (attribute: Attribute): boolean =>
  (attribute.local === "name" || attribute.local === "key") && namesSecret(attribute);

// `<input type="password">` and `id="password"` name the `value` only; content under them is a label.
const namesValue = (attribute: Attribute): boolean =>
  isSecretName(attribute) ||
  (attribute.local === "id" && namesSecret(attribute)) ||
  (attribute.local === "type" && /^password$/i.test(attribute.text));

// Where an element or a `<meta name="csrf-token">` keeps its value.
const valueAttribute = /^(?:value|val|data|content)$/;

const attributeRange = (text: string, { start, end, text: inner }: Attribute, inTag: boolean) => {
  // An empty value holds nothing, and a bracketed one (`{password}`) is the key rule's.
  if (inner === "" || (/[{[]/.test(text[start] ?? "") && !inner.startsWith(marker))) return;

  if (inTag && inner === marker) return { start, end, keep: true, whole: true };
  const escaped = text[end - 2] === "\\" && text[start] !== "\\";

  // The key rule reads `\"` as an escape and XML does not: whichever ends later.
  return credential(
    text,
    start,
    escaped && isQuote(text[start]) ? Math.max(end, closeOf(text, start, false)) : end
  );
};

const gluedValue = /[^\s)\]>,;:.({|'"`\\]/y;

const emptyTag = /\s*\/?(?=>)/y;

// `resume <session id>, 40 rows` is text: no attribute, no closer, and nothing glued to its `>`.
const isPlaceholder = (text: string, name: string, tag: Tag, offset: number, close: number) => {
  if (tag.attributes.length > 0 || endOf(emptyTag, text, offset) === close) return false;

  if (endOf(gluedValue, text, close + 1) > close + 1) return false;

  return !hasCloser(text, name, close + 1, text.length);
};

const holdsValue = (tag: Tag): boolean =>
  tag.attributes.some(({ local }) => valueAttribute.test(local));

// `<meta name="csrf-token" content="x">` has no content: what follows it is other text.
const isVoidMeta = (text: string, name: string, tag: Tag, close: number): boolean =>
  /^meta$/i.test(name) && holdsValue(tag) && !hasCloser(text, name, close + 1, text.length);

// A sensitive element's content; self-closing or with a `value` attribute, its attributes too.
const contentRange = (
  text: string,
  name: string,
  tag: Tag,
  offset: number,
  close: number
): Range | undefined => {
  const hasValue = tag.attributes.some(({ local }) => local === "value");
  const selfClosing = text[close - 1] === "/";
  const holdsContent = !selfClosing && !hasValue && !isVoidMeta(text, name, tag, close);
  const named = holdsContent && tag.attributes.some(isSecretName);

  if (!sensitive(name) && !named) return;

  if (isPlaceholder(text, name, tag, offset, close)) return;

  if (selfClosing) return credential(text, offset + 1, close - 1);
  const end = elementEnd(text, name, close + 1);

  if (!hasValue) {
    const content = credential(text, close + 1, end);

    return content === undefined ? undefined : { ...content, after: close };
  }

  // Both hold a value: hide to the end of the closing tag's line, which a second pass leaves alone.
  return credential(text, offset + 1, end > close + 1 ? lineEnd(text, end) : close);
};

// All attributes of a tag; those of a cut one run from its first value to the end of its last one's line.
const tagRange = (text: string, tag: Tag, offset: number): Range | undefined => {
  if (tag.close !== undefined) return credential(text, offset + 1, tag.close);
  const start = tag.attributes.find(({ local }) => valueAttribute.test(local))?.start ?? offset;

  const last = tag.attributes.at(-1)?.end ?? start;

  return credential(text, start, lineEnd(text, Math.max(start, last)));
};

const attributeRanges = (text: string, tag: Tag, named: boolean) =>
  tag.attributes
    .filter(
      ({ local, name }) => isSensitiveAttribute(name) || (named && valueAttribute.test(local))
    )
    .map((attribute) => attributeRange(text, attribute, tag.close !== undefined));

/**
 * Every credential of the element named `name` whose attributes start at `offset`, in text order: its
 * sensitive attributes, a `value` that a sibling names, and its content. `whole` is false when the
 * text is not a whole tag.
 */
export const elementCredentials = (text: string, name: string, offset: number) => {
  if (text[offset] === ">" && !sensitive(name)) return { ranges: [], whole: true };
  const tag = scanTag(text, name, offset);
  const named = tag.attributes.some(namesValue);

  const content =
    tag.close === undefined ? undefined : contentRange(text, name, tag, offset, tag.close);

  // `<password data={x} plain="y">`: any of its attributes may be the secret, and so may the content.
  const hidesTag =
    sensitive(name) && holdsValue(tag) && (content === undefined || content.after === tag.close);

  const ranges = hidesTag ? [tagRange(text, tag, offset)] : attributeRanges(text, tag, named);

  return {
    ranges: [...ranges, content].filter((range) => range !== undefined),
    whole: tag.close !== undefined,
  };
};

const markupEscape =
  /&(?:amp;){0,3}(?:lt|gt|quot|apos|#0{0,4}(?:34|39|60|62)|#x0{0,4}(?:22|27|3c|3e));|\\{1,8}u00(?:22|27|3c|3e)/gi;

const markupCharacter = (escape: string): string => {
  if (/(?:lt|60|3c);?$/i.test(escape)) return "<";

  if (/(?:gt|62|3e);?$/i.test(escape)) return ">";

  return /(?:quot|34|22);?$/i.test(escape) ? '"' : "'";
};

// How much of an escaped element is decoded; content that goes on is hidden to its line's end.
const MAX_ESCAPED = 2048;

const escapedOpen = /&(?:amp;){0,3}(?:lt|#0{0,4}60|#x0{0,4}3c);|\\{1,8}u003c/gi;

// How many `<` a tag may hold in its quoted values, which bounds the work of tags that never close.
const MAX_OPENS = 4;

// `name="password"` and `type="password"` make another element's value a credential: worth decoding.
const hasNamingAttribute = (text: string, offset: number): boolean => {
  const head = text.slice(offset, offset + MAX_ESCAPED);
  let end = 0;

  for (let opens = 0; opens < MAX_OPENS && end < head.length; opens++) {
    end = nextIndex(escapedOpen, head, end + 1);
  }

  return /(?:type|name|key|id)\s{0,16}=/i.test(head.slice(0, end));
};

type Decoded = {
  readonly plain: string;
  /** Where the decoding stopped in the text. */
  readonly stop: number;
  /** Each escape's end, decoded and in the source. */
  readonly steps: ReadonlyArray<readonly [plain: number, raw: number]>;
};

const quotedText = /"[^"]*"|'[^']*'/g;

// Whether the element is over: its closing tag ended, or another tag opens inside its own.
const isOver = (plain: string, name: string, opens: number): boolean => {
  if (plain.endsWith(">")) {
    const closer = plain.lastIndexOf("</");

    return (
      closer >= 0 && plain.length - closer < 160 && hasCloser(plain, name, closer, plain.length)
    );
  }

  if (!plain.endsWith("<") || opens > MAX_OPENS) return opens > MAX_OPENS && !plain.includes(">");
  const markupText = plain.replace(quotedText, "");

  return !/["'>]/.test(markupText);
};

const decodeElement = (text: string, name: string, offset: number): Decoded => {
  const limit = Math.min(text.length, offset + MAX_ESCAPED);
  const source = text.slice(offset, limit);
  const steps: Array<readonly [number, number]> = [];
  let plain = "";
  let copied = 0;
  let opens = 0;

  for (const escape of source.matchAll(markupEscape)) {
    const character = markupCharacter(escape[0]);

    plain += source.slice(copied, escape.index) + character;
    copied = escape.index + escape[0].length;
    steps.push([plain.length, copied]);
    opens += Number(character === "<");

    if (/[<>]/.test(character) && isOver(plain, name, opens)) {
      return { plain, stop: offset + copied, steps };
    }
  }

  return { plain: plain + source.slice(copied), stop: limit, steps };
};

// Documentation's `&lt;password&gt; and …`: nothing glued to it.
const escapedPlaceholder = /^\s*>(?:[\s)\]>,;:.({|'"`\\]|$)/;

/** A sensitive element written with escapes: read decoded by the same scanner, its ranges mapped back. */
export const escapedCredentials = (text: string, name: string, offset: number) => {
  if (!sensitive(name) && !hasNamingAttribute(text, offset)) return { ranges: [], whole: false };
  const { plain, stop, steps } = decodeElement(text, name, offset);

  if (escapedPlaceholder.test(plain) && !hasCloser(plain, name, 0, plain.length)) {
    return { ranges: [], whole: true };
  }

  const rawAt = (at: number): number => {
    const [from, raw] = steps.findLast(([start]) => start <= at) ?? [0, 0];

    return offset + raw + at - from;
  };

  const rawEnd = (at: number): number =>
    at === plain.length && stop < text.length ? lineEnd(text, stop) : rawAt(at);

  const { ranges, whole } = scanApart(() => elementCredentials(plain, name, 0));

  return {
    ranges: ranges.map((range) => ({
      ...range,
      start: rawAt(range.start),
      end: rawEnd(range.end),
      ...(range.after !== undefined && { after: rawAt(range.after) }),
    })),
    whole,
  };
};

const opensValue = /[\r\n"'`\\:=([{,>][^\S\r\n]{0,16}$/;

const closesValue = /[^\S\r\n]{0,16}(?:$|[\r\n"'`\\)\]},;<])/y;

// `bearer abcdefghi` as a whole value: nothing but the scheme and its token between delimiters.
const standsAlone = (text: string, index: number, end: number): boolean => {
  if (index > 0 && !opensValue.test(text.slice(Math.max(0, index - 17), index))) return false;

  return endOf(closesValue, text, end) > end || end === text.length;
};

const segmented = /^[^.-]+(?:[.-][^.-]+){2}/;

// Prose says "a basic example"; a credential has a token shape, or follows the HTTP spelling.
const looksLikeCredential = (scheme: string, token: string): boolean => {
  if (token.length >= 32) return true;

  // `bearer abc-def-ghi` in any case; `bearer token-based` and `basic drag-and-drop` are prose (V-248).
  if (/^bearer$/i.test(scheme) && token.length >= 8 && segmented.test(token)) return true;

  if (/^(?:Bearer|Basic)$/.test(scheme) && token.length >= 6 && /[0-9+/=_~.-]/.test(token)) {
    return true;
  }

  return (
    token.length >= 8 &&
    (/[0-9+/=_~]/.test(token) || /[a-z].*[A-Z]|[A-Z].*[a-z].*[A-Z]/.test(token))
  );
};

// Nouns that follow the word itself, and are nobody's token.
const schemeProse =
  /^(?:basic\s+(?:information|training|authentication|authorization|knowledge|principles|concepts|education|research|settings|features|functionality|operations|overview|structure|requirements|configuration|examples|understanding)|bearer\s+(?:instruments?|certificates?|authentication|authorization|credentials?))$/i;

// HTTP scheme names are case-insensitive, and an opaque token may be letters only (V-248).
const wholeValue = (text: string, index: number, start: number, end: number): boolean => {
  if (schemeProse.test(text.slice(index, end))) return false;
  const length = end - start;
  const tokenLike = length >= 8 || (length >= 6 && /[0-9+/=_~.-]/.test(text.slice(start, end)));

  return tokenLike && standsAlone(text, index, end);
};

const bearerToken = /[A-Za-z0-9+/_.~-]+=*/y;

// The same with text after an `=`: `abc=defghi` is one token (V-500).
const bearerWord = /[A-Za-z0-9+/_.~-][A-Za-z0-9+/_.~=-]*/y;

// A padded token (`dXNlcjpwYXNz=`) is not a key: only a sensitive name, `=` and a value.
const keyAhead = (text: string, start: number, end: number): boolean => {
  if (text[end - 1] !== "=" || !/\S/.test(text[end] ?? " ")) return false;

  return sensitive(text.slice(start, end).replace(/=+$/, ""));
};

/** `Bearer password=x`, or a padded token with text glued on: where the word starts and its `=` ends. */
export const bearerKey = (text: string, offset: number) => {
  const start = endOf(spaces, text, offset);
  const end = endOf(bearerToken, text, start);

  return keyAhead(text, start, end) ? { start, end } : undefined;
};

export const bearerCredential = (text: string, match: RegExpExecArray, offset: number) => {
  const start = endOf(spaces, text, offset);
  const end = endOf(bearerWord, text, start);

  if (text.startsWith(marker, start)) return credential(text, start, valueEnd(text, start, "word"));

  return looksLikeCredential(match[0], text.slice(start, end)) ||
    wholeValue(text, match.index, start, end)
    ? credential(text, match.index, end)
    : undefined;
};

const sqlAssign = /(?:FOR[^\S\r\n]+[^\s=]{1,256}[^\S\r\n]*)?=[^\S\r\n]*/iy;

// SQL quotes a password; prose such as "password is required" names one without giving it.
const sqlValue = /["'`=]|FOR[^\S\r\n]|\[redacted\]|\$\w{0,64}\$|(?:E|N|U&)'/iy;

const sqlGap = /\s{0,64}/y;

// `E'…'`, `N'…'` and `U&'…'`: the letters belong to the quoted value.
const sqlPrefix = /(?:E|N|U&)(?=')/iy;

const dollarQuote = /\$\w{0,64}\$/y;

const MAX_SQL_VALUE = 4096;

// Past a quoted SQL value, also `$$…$$` and `$tag$…$tag$`; `start` when none is there.
const sqlQuotedEnd = (text: string, start: number): number => {
  const open = endOf(dollarQuote, text, start);

  if (open > start) {
    const close = text.slice(open, open + MAX_SQL_VALUE).indexOf(text.slice(start, open));

    return close < 0 ? lineEnd(text, open) : open + close + open - start;
  }

  const quote = endOf(sqlPrefix, text, start);
  const close = closeOf(text, quote, true);

  return close > quote ? close : start;
};

export const sqlCredential = (text: string, match: RegExpExecArray, offset: number) => {
  const identified = /^IDENTIFIED/i.test(match[0]);
  const below = identified ? endOf(sqlGap, text, offset) : offset;
  const after = endOf(sqlValue, text, below) > below ? below : endOf(spaces, text, offset);

  if (!identified && endOf(sqlValue, text, after) === after) return;
  const start = endOf(sqlAssign, text, after);
  const prefixed = endOf(dollarQuote, text, start) > start || endOf(sqlPrefix, text, start) > start;
  const quoted = prefixed ? sqlQuotedEnd(text, start) : start;

  return credential(text, start, quoted > start ? quoted : valueEnd(text, start, "sql"));
};

// A placeholder or a keyword stands for a value: `?`, `$1`, `:password`, `NULL`.
const sqlPlaceholder = /^(?:\?\d*|\$\d+|[:@]\w+|%s|%\(\w+\)s|NULL|DEFAULT|\[redacted\])$/i;

// Past a string in a row, over line breaks. A backslash escapes the quote only when the value goes on.
const rowStringEnd = (text: string, start: number, stop: number): number | undefined => {
  const quote = text[start];

  for (let at = start + 1; at < stop; at++) {
    if (text[at] === "\\" && !/[,)\s]/.test(text[at + 2] ?? "")) at++;
    else if (text[at] === quote && text[at + 1] === quote) at++;
    else if (text[at] === quote) return at + 1;
  }
};

// The end of one value of a row: the `,` or `)` after it, past nested calls; undefined when cut off.
const rowValueEnd = (text: string, start: number): number | undefined => {
  const limit = Math.min(text.length, start + MAX_SQL_VALUE);
  let depth = 0;

  for (let at = start; at < limit; at++) {
    const char = text[at];

    if (char === "'" || char === '"' || char === "`") {
      const close = rowStringEnd(text, at, limit);

      if (close === undefined) return;
      at = close - 1;
    } else if (char === "$") at = Math.max(at, sqlQuotedEnd(text, at) - 1);
    else if (depth === 0 && (char === "," || char === ")")) return at;
    else depth += Number(char === "(" || char === "[") - Number(char === ")" || char === "]");
  }
};

type Row = {
  readonly values: ReadonlyArray<readonly [start: number, stop: number]>;
  readonly end: number | undefined;
};

// The values of the row that opens at `offset`; no `end` when the row is cut off.
const readRow = (text: string, offset: number): Row => {
  const values: Array<readonly [number, number]> = [];

  for (let at = offset; ;) {
    const start = endOf(sqlGap, text, at + 1);
    const stop = rowValueEnd(text, start);

    if (stop === undefined) return { values, end: undefined };
    values.push([start, stop]);

    if (text[stop] === ")") return { values, end: stop + 1 };
    at = stop;
  }
};

const hiddenValues = (
  text: string,
  hidden: ReadonlyArray<boolean>,
  row: Row
): ReadonlyArray<Range> =>
  row.values.flatMap(([start, stop], column) => {
    const value = text.slice(start, stop).trimEnd();

    if (hidden[column] !== true || sqlPlaceholder.test(value)) return [];
    const range = credential(text, start, start + value.length);

    return range === undefined ? [] : [range];
  });

// A row that can't be split by column hides whole: which value is the credential is unknown.
const wholeRow = (text: string, offset: number, end: number | undefined): ReadonlyArray<Range> => {
  const stop =
    end === undefined ? lineEnd(text, Math.min(text.length, offset + MAX_SQL_VALUE)) : end - 1;

  const range = credential(text, offset + 1, stop);

  return range === undefined ? [] : [range];
};

/** The values of the credential columns in every row of an `INSERT`, and where the rows end. */
export const insertCredentials = (text: string, columns: string, offset: number) => {
  const hidden = columns.split(",").map((column) => sensitive(column));
  const ranges: Range[] = [];
  let end = offset;

  for (let at = offset; hidden.includes(true) && text[at] === "(";) {
    const row = readRow(text, at);

    if (row.end === undefined || row.values.length !== hidden.length) {
      ranges.push(...wholeRow(text, at, row.end));
    } else ranges.push(...hiddenValues(text, hidden, row));

    if (row.end === undefined) break;
    end = row.end;
    at = endOf(rowGap, text, end);
  }

  return { ranges, end };
};

const rowGap = /\s{0,64},\s{0,64}(?=\()/y;

const netrcEntry =
  /(?:\bmachine\s+\S+|\bdefault\s+login\s+\S+)\s+(?:(?:login|account)\s+\S+\s+){0,2}$/;

// A line of its own, `password hunter2`: only a word with letters and digits is no prose, and no algorithm.
const passwordLine =
  /[^\S\r\n]+(?!(?:sha|md|base|argon|pbkdf|oauth|utf|bcrypt|scrypt|totp|v)-?\d)(?=[^\s\d]*\d)(?=[^\sA-Za-z]*[A-Za-z])[^\s:=()[\]{}]{6,128}[^\S\r\n]*(?![^\r\n])/iy;

// The rest of an entry whose `machine` stands on another line: `login bob password hunter2`.
const loginLine = /(?:^|[\r\n])[^\S\r\n]{0,64}login[^\S\r\n]+[^\s:=]{1,128}[^\S\r\n]+$/;

const startsLine = /(?:^|[\r\n])[^\S\r\n]{0,64}$/;

/** netrc's `machine host login bob password x`, or its `password` line alone: the word after `password` (V-251). */
export const netrcCredential = (text: string, match: RegExpExecArray, offset: number) => {
  if (match[0] !== "password") return;
  const before = recent(text, match.index);

  const alone =
    (startsLine.test(before) || loginLine.test(before)) &&
    (before.length < match.index ? /[\r\n]/.test(before) : true) &&
    endOf(passwordLine, text, offset) > offset;

  if (!alone && !netrcEntry.test(before)) return;
  const start = endOf(spaces, text, offset);

  return credential(text, start, valueEnd(text, start, "word"));
};

/** Redis's command, alone on its line or after its prompt. */
export const redisAuth = /\bAUTH(?=[^\S\r\n]+\S)/;

const redisPrompt = /(?:^|[\r\n])[^\S\r\n]{0,64}(?:[\w.:[\]-]{1,128}>[^\S\r\n]{0,16})?$/;

const redisWord =
  /[^\S\r\n]+(?=[^\s\d]{0,256}\d)(?=[^\sA-Za-z]{0,256}[A-Za-z])[^\s:()[\]{}]{6,256}[^\S\r\n]*(?![^\r\n])/y;

const redisUser = /[^\S\r\n]+[\w.-]{1,128}(?=[^\S\r\n]+\S)/y;

/** `AUTH x` and `AUTH user x`: a word with letters and digits that ends the line. */
export const redisAuthCredential = (text: string, index: number, offset: number) => {
  if (!text.startsWith("AUTH", index) || !redisPrompt.test(recent(text, index))) return;
  const alone = endOf(redisWord, text, offset) > offset;
  const from = alone ? offset : endOf(redisUser, text, offset);

  if (!alone && (from === offset || endOf(redisWord, text, from) === from)) return;
  const start = endOf(spaces, text, from);
  const user = text.slice(endOf(spaces, text, offset), from);

  // A user that is a token itself goes too.
  const both = !alone && (vendorToken.test(user) || opaqueCredential(user, 0) !== undefined);

  return credential(
    text,
    both ? endOf(spaces, text, offset) : start,
    valueEnd(text, start, "word")
  );
};

// Getters and factories take a credential's name, not the credential.
const nameVerb =
  /^(?:get|has|delete|remove|find|load|read|fetch|lookup|describe|list|create|generate|rotate|require|use)(?=[A-Z_]|$)/;

const isLogin = new RegExp(`^${loginName}$`, "i");

const argumentGap = /\s{0,64},\s{0,64}(?=\\*["'`]|\[redacted\])/y;

const loginUser = /[A-Za-z_$][\w$.]{0,128}/y;

// Past the quoted argument at `start` and each one glued to it by a comma.
const argumentsEnd = (text: string, start: number): number => {
  let end = start;

  for (let at = start; ;) {
    const close = text.startsWith(marker, at) ? at + marker.length : closeOf(text, at, false);

    if (close <= at) return at === start ? lineEnd(text, start) : end;
    end = close;
    at = endOf(argumentGap, text, end);

    if (at === end) return end;
  }
};

// `auth("basic")` and `authenticate(req, "jwt")` name a scheme (V-263).
const schemeName = /(["'`])(?:basic|bearer|digest|jwt|oauth2?|local|none)\1/iy;

/** `login(user, "x")` and `auth("bob", "x")`: the arguments after the user's name. */
export const loginCredential = (text: string, offset: number): Range | undefined => {
  const quoted = closeOf(text, offset, false);
  const user = quoted > offset ? quoted : endOf(loginUser, text, offset);
  const start = endOf(argumentGap, text, user);

  if (start === user || user === offset) return;
  const scheme = endOf(schemeName, text, start);

  if (scheme === start) return credential(text, start, argumentsEnd(text, start));
  const next = endOf(argumentGap, text, scheme);

  return next === scheme ? undefined : credential(text, next, argumentsEnd(text, next));
};

// `resetPassword("bob@x.test")` names an account (V-263).
const accountVerb = /^(?:reset|forgot|recover|request)_?[A-Z]/;

const quotedEmail = /(["'`])[\w.+-]{1,64}@[\w-]{1,64}(?:\.[\w-]{1,64}){1,8}\1/y;

const namesAccount = (text: string, last: string, offset: number): boolean =>
  (last === "auth" && endOf(schemeName, text, offset) > offset) ||
  (accountVerb.test(last) && sensitive(last) && endOf(quotedEmail, text, offset) > offset);

// `setCookie("sid", "x")` holds the value second; `sessionKey("x", "billing")` only builds a name.
const secretName = /pass(?:word|phrase|code)|secret|credential|cookie/i;

const setter = /^(?:[Ss]et|[Pp]ut|[Ss]tore|[Ss]ave|[Aa]dd|[Uu]pdate)(?:_|[A-Z])/;

const checkVerb = /^(?:verify|hash|check|compare|validate|is|decode|parse|encode)[A-Z_]/;

const sample = /(["'`])[A-Za-z]{0,3}\1\s{0,16}\)/y;

// `verifyToken("abc")` and `hashPassword("x")`: up to three letters are a test's sample.
const isSample = (text: string, last: string, offset: number): boolean =>
  checkVerb.test(last) && endOf(sample, text, offset) > offset;

/** `setPassword("x")`, `password('x')`, `.withToken("x")`: the first quoted argument, and any after it for a setter or a secret's name. */
export const callCredential = (text: string, name: string, offset: number): Range | undefined => {
  const last = name.slice(name.lastIndexOf(".") + 1);
  const account = namesAccount(text, last, offset);
  const second = account || isLogin.test(last) ? loginCredential(text, offset) : undefined;

  if (account || second !== undefined) return second;

  if (/^authenticate$/i.test(last)) return singleAuthCredential(text, offset);

  if (nameVerb.test(last) || !sensitive(last) || isSample(text, last, offset)) return;

  if (secretName.test(last) || setter.test(last))
    return credential(text, offset, argumentsEnd(text, offset));
  const close = closeOf(text, offset, false);

  return credential(text, offset, close > offset ? close : lineEnd(text, offset));
};

// `["token", "count"]`: a list of fields, not a name and its value.
const fieldNoun =
  /(["'])(?:count|name|type|id|user|username|email|length|url|host|port|value|kind|status|expires|expires_?(?:at|in)|created_?at|updated_?at|label|role|scope|limit|total|usage)\1/iy;

/** `["password", "x"]` and argv text `[…, "--password", "x"]`: the element after a credential name. */
export const tupleCredential = (text: string, label: string, index: number, offset: number) => {
  if (!sensitive(label)) return;

  const opener = text
    .slice(Math.max(0, index - 64), index)
    .trimEnd()
    .at(-1);

  if (opener !== "[" && !label.startsWith("-")) return;

  if (!label.startsWith("-") && endOf(fieldNoun, text, offset) > offset) return;
  const close = closeOf(text, offset, false);

  return credential(text, offset, close > offset ? close : lineEnd(text, offset));
};

/**
 * Any name before a blank and a word that may be random; `namedCredential` reads both. The digit is
 * asked for here, so prose costs no call.
 */
export const named = new RegExp(
  String.raw`(?<![\w.$/-])(?<named>[\w.-]{2,128})(?![\w.-])(?=[\s：])(?=${spacedGap.source}["'\x60]?(?=[A-Za-z_-]{0,255}\d)[\w-]{12})`
);

// `server.key` and `prod.token` are files. A session's id, a passed test and an `auth` module are records.
const recordName = /\.(?:key|token|secret|cookies?|credentials?)$|(?:session|^pass|^auth)$/i;

// Whole words around one short number, as in `OAuth2ClientProvider`: a type or a variable.
const wordedName =
  /^(?=\D*\d{1,4}\D*$)(?=.*[a-z]{4})(?:[a-z]{3,}(?![a-z]))?(?:[A-Z]{1,5}(?:[a-z]{3,}(?![a-z])|(?=[\d_-]|$))|\d{1,4}(?:[a-z]{3,}(?![a-z]))?|[_-])+$/;

/** `refresh_token x` and `ENV GITHUB_TOKEN x`: a random-looking word after any credential's name (V-529). */
export const namedCredential = (text: string, name: string, offset: number) => {
  if (recordName.test(name) || !sensitive(name)) return;
  const range = spacedCredential(text, offset);

  return range === undefined || wordedName.test(text.slice(range.start, range.end))
    ? undefined
    : range;
};
