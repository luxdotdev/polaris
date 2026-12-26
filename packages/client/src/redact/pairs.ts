/** Credentials under a key: `key=value`, `key: value`, headers, YAML blocks and name/value pairs. */
import { bearerValue } from "./commands.ts";
import { paddedToken, sensitive, vendorToken } from "./keys.ts";
import {
  bracketEnd,
  closeOf,
  credential,
  encodedQuoteSource,
  gluedTail,
  endOf,
  indentOf,
  indentedBlock,
  isBracketValue,
  isBreak,
  isQuote,
  keyTailSource,
  lineBreak,
  lineEnd,
  marker,
  nextIndex,
  nextLineCredential,
  opaqueCredential,
  openLength,
  pinCredential,
  type Range,
  separatorSource,
  spaces,
  scanApart,
  stopAt,
  stopFor,
  valueEnd,
} from "./scan.ts";

// The codes of `"`, `&`, `'`, `:` and `=`, which end a key instead (V-253).
const endingHex = "(?:2[267]|3[aAdD])";

// A character of a key written as `\uXXXX`.
const unicodeEscape = String.raw`\\u(?!00${endingHex})[0-9a-fA-F]{4}`;

const entity = String.raw`&#(?!0{0,4}(?:3[489]|58|61);|[xX]0{0,4}${endingHex};)[xX]?[0-9a-fA-F]{2,7};`;

// The same, and `\xXX`, `&#NN;` or `&#xXX;` (V-500).
const anyEscape = String.raw`(?:${unicodeEscape}|\\x(?!${endingHex})[0-9a-fA-F]{2}|${entity})`;

// A key starts a word, or follows an escape that ends one: Go's `\u0026`, Gson's `\u003d` and `\u0027`.
const labelStart = String.raw`(?:(?<![\w.-])(?<!\\(?=u[0-9a-fA-F]{4}))|(?<kpre>\\u00${endingHex}))`;

// Plain runs are one character class, not a repeated group: that overflowed JSC's regex stack (ENG-1516).
// The lookahead stops the engine from retrying every shorter prefix of a word that is not a key.
const labelWith = (escape: string, repeat: string): string =>
  String.raw`(?<label>(?:[\w.-]+|${escape}[\w.-]*)(?:${escape}[\w.-]*)${repeat})(?![\w.-])`;

const separator = `(?<sep>${separatorSource})`;

const keyWith = (escape: string, repeat: string): RegExp =>
  new RegExp(String.raw`${labelStart}${labelWith(escape, repeat)}${keyTailSource}${separator}`);

export const key = keyWith(unicodeEscape, "*");

/**
 * `key` that also reads `\xXX` and character entities in a key; it scans any text a fifth slower. A
 * key starts at any of them, so the cap on how many it holds bounds the work and hides nothing.
 */
export const escapedKey = keyWith(anyEscape, "{0,128}");

/** Whether a text holds an escape that only `escapedKey` reads. */
export const hasRareEscape = (text: string): boolean => text.includes("&#") || text.includes("\\x");

export type Pair = {
  readonly text: string;
  readonly label: string;
  readonly before: number;
  readonly offset: number;
  readonly separator: string;
};

// Under a quoted key, an unquoted value stops at that quote or a JSON `}` or `]`.
const openerEnd = (text: string, start: number, end: number, opener: string | undefined) => {
  if (opener === undefined || !isQuote(opener)) return end;

  for (let at = start; at < end; at++) {
    const char = text[at];

    if (text.startsWith(marker, at)) at += marker.length - 1;
    else if (char === opener || char === "}" || char === "]") return at;
  }

  return end;
};

const encodedOpener = new RegExp(`(?:${encodedQuoteSource})$`, "i");

// The quote a key opened with; `&quot;` and `\\u0027` count as a quote (V-253).
const openerOf = (text: string, before: number): string | undefined => {
  const opener = text[before - 1];

  if (opener !== ";" && opener !== "2" && opener !== "7") return opener;

  return encodedOpener.test(text.slice(Math.max(0, before - 16), before)) ? '"' : opener;
};

const httpScheme = /[!#$%&'*+.^_`|~\w-]+[^\S\r\n]+(?=\S)/y;

const schemeOnly = /[!#$%&'*+.^_`|~\w-]*[^\S\r\n]*/y;

// An HTTP header left empty at a line break continues on whitespace-led lines.
const headerValue = ({ text, before }: Pair, start: number) => {
  const open = openLength(text, start);

  if (open > 0) {
    const close = closeOf(text, start, false);

    if (close > start) return { inner: start + open, end: close - open, close };
    const line = nextIndex(lineBreak, text, start);

    return { inner: start + open, end: line, close: line };
  }

  const end = openerEnd(text, start, lineEnd(text, start), text[before - 1]);

  const folded = endOf(schemeOnly, text, start) === end && isBreak(text[end]);
  const fold = folded ? indentedBlock(text, 0, end) : undefined;

  return { inner: start, end: fold?.end ?? end, close: fold?.end ?? end };
};

const headerCredential = (pair: Pair, start: number): Range | undefined => {
  const { text, label } = pair;
  const value = headerValue(pair, start);

  if (/cookies?$/i.test(label)) return credential(text, start, value.close);

  const afterScheme = endOf(httpScheme, text, value.inner);

  if (afterScheme === value.inner || afterScheme >= value.end) {
    return credential(text, start, value.close);
  }

  return credential(text, afterScheme, value.end);
};

const isHeader = ({ text, label, separator, offset }: Pair): boolean => {
  if (/(?:^|[-_.])authorization$/i.test(label)) {
    if (separator === ":") return true;
    const start = endOf(spaces, text, offset);

    return endOf(httpScheme, text, start) > start;
  }

  return separator === ":" && /(?:^|[-_.])cookies?$/i.test(label);
};

const blockIndicator = /[|>][+-]?[1-9]?[+-]?[^\S\r\n]*(?=[\r\n]|$)/y;

const lineGap = /\s{0,256}/y;

// `"password":` with its JSON value on the next line, no deeper than the key (V-262).
const nextLineValue = ({ text, before }: Pair, start: number): Range | undefined => {
  if (!isQuote(openerOf(text, before))) return;
  const at = endOf(lineGap, text, start);

  if (isBracketValue(text, at)) return credential(text, at, bracketEnd(text, at));
  const close = openLength(text, at) > 0 ? closeOf(text, at, false) : at;

  return credential(text, at, close);
};

const blockValue = (pair: Pair, start: number): Range | undefined => {
  const { text, before } = pair;
  const indicator = endOf(blockIndicator, text, start);
  const from = indicator > start ? indicator : start;

  if (from !== text.length && !isBreak(text[from])) return;

  const block = indentedBlock(text, indentOf(text, before), from, indicator === start);

  if (block === undefined) {
    return indicator > start ? credential(text, start, indicator) : nextLineValue(pair, start);
  }

  return credential(text, indicator > start ? start : block.start, block.end);
};

// `\npassword=` in escaped text: the `n` belongs to the escape, not the key.
const keyName = (text: string, label: string, before: number): string =>
  decodeLabel(text[before - 1] === "\\" && /^[ntr]/.test(label) ? label.slice(1) : label);

const escapedCharacter = /\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|&#x([0-9a-f]+);|&#(\d+);/gi;

const decodeLabel = (label: string): string =>
  /[\\&]/.test(label)
    ? label.replace(escapedCharacter, (_, u?: string, x?: string, hex?: string, decimal?: string) =>
        String.fromCharCode(
          decimal === undefined
            ? Number.parseInt(u ?? x ?? hex ?? "", 16)
            : Number.parseInt(decimal, 10)
        )
      )
    : label;

const sourceFile = /\.[cm]?[jt]sx?$/;

// `auth.ts:42:10` is a source location, not the value of a key named `auth.ts`.
const location = /\d+(?::\d+)?\)?(?![\w:?&#=])/y;

// `API Key:` and `AWS Secret Access Key [None]:` name a credential across capitalised words.
const titleWords = /(?:[A-Z][\w-]*[^\S\r\n]){1,3}$/;

const keyKind = /\b(?:api|access|secret|private|auth)[^\S\r\n]$/;

const sensitiveName = (text: string, name: string, before: number): boolean =>
  sensitive(name) ||
  (name === "key" && keyKind.test(text.slice(Math.max(0, before - 16), before))) ||
  sensitive(`${titleWords.exec(text.slice(Math.max(0, before - 64), before))?.[0] ?? ""}${name}`);

const valueGap = /(?:[^\S\r\n]|%(?:25){0,8}20)*/y;

// `=>` is one separator.
const valueStart = ({ text, offset, separator }: Pair): number =>
  endOf(valueGap, text, offset + Number(separator === "=" && text[offset] === ">"));

const pairValue = (pair: Pair, start: number): Range | undefined => {
  const { text, before, separator } = pair;

  const stop = separator === ":" ? "colon" : "assign";

  if (isBracketValue(text, start)) {
    const close = bracketEnd(text, start);
    const glued = gluedTail.test(text[close] ?? "");

    return credential(text, start, glued ? stopAt(stop, text, close) : close);
  }

  if (isHeader(pair)) return headerCredential(pair, start);

  const block = separator === ":" ? blockValue(pair, start) : undefined;

  if (block !== undefined) return block;

  const from = endOf(bearerValue, text, start);
  const opener = openerOf(text, before);

  if (openLength(text, start) > 0 || !isQuote(opener)) {
    return credential(text, start, valueEnd(text, from, stop));
  }

  // Searched only up to the closing quote, so runs of quoted keys stay linear.
  const clip = openerEnd(text, start, lineEnd(text, start), opener);

  return credential(text, start, from + nextIndex(stopFor(stop), text.slice(from, clip), 0));
};

// An unquoted `value=` word ends at a blank, `>` or `/>`.
const attributeStop = /[\s>]|\/>/g;

export const nameField = /^(?:name|key|header|headername|field|param|parameter|variable|env)$/i;

const nameWord = /[^\s,;&"'`}>\]\\]{1,128}/y;

// The sibling `value` of a name field, with no other field between them.
const sibling =
  /[^{}<>[\]:=]{0,64}?(?:(?<![\w.-])|(?<=\\[nrt]))(?<q>\\*["'`]?)(?:value|val)\k<q>[^\S\r\n]*(?<sep>[:=])/iy;

// The next item of a YAML list: its `value` belongs to another name.
const nextItem = /\n[^\S\r\n]*-\s/;

/** `{"name":"DB_PASSWORD","value":"x"}`, `- name: X\n  value: x`, `<add key="Password" value="x"/>`. */
const siblingCredential = (pair: Pair, start: number): Range | undefined => {
  const { text } = pair;
  const open = openLength(text, start);
  const close = open > 0 ? closeOf(text, start, false) : endOf(nameWord, text, start);

  if (close <= start || !sensitive(text.slice(start + open, close - open))) return;
  sibling.lastIndex = close;
  const match = sibling.exec(text);

  if (match === null || nextItem.test(match[0])) return;
  const offset = sibling.lastIndex;
  const separator = match.groups?.sep ?? "=";
  const before = match.index + match[0].search(/val/i);
  const valuePair = { text, label: "value", before, offset, separator };
  const valueAt = valueStart(valuePair);

  const structured =
    openLength(text, valueAt) > 0 ||
    isBracketValue(text, valueAt) ||
    endOf(bearerValue, text, valueAt) > valueAt;

  if (separator === ":" || structured) return pairValue(valuePair, valueAt);

  const from = text.startsWith(marker, valueAt) ? valueAt + marker.length : valueAt;

  return credential(text, valueAt, nextIndex(attributeStop, text, from));
};

const valueField = /^(?:header)?val(?:ue)?$/i;

const shortName = /^k$/i;

const shortValue = /^v$/i;

// A comma or a line break before the next field; `\n` too, in escaped text.
const fieldGap = /(?:[^\S\r\n]|\\[rt]){0,64}(?:,|\r?\n|\\n)(?:\s|\\[nrt]){0,256}/y;

const fieldKey = /(\\{0,8}["'`]?)([\w.-]{1,128})\1[^\S\r\n]{0,16}:(?![:=])[^\S\r\n]{0,64}/y;

// An unquoted value: a comma ends it only before another field.
const bareField =
  /(?:[^,{}[\]\r\n\\]|,(?!\s{0,64}\\{0,8}["'`]?[\w.-]{1,64}\\{0,8}["'`]?\s{0,16}:)){0,512}/y;

const MAX_FIELDS = 32;

const MAX_BRACKET = 2048;

const mappingKey = /(?:^|\n)[^\S\r\n]*(?:-[^\S\r\n]+)*$/;

// A YAML value runs to the end of its line, and a block under it to the first line as far left as its key.
const mappingEnd = (text: string, start: number, column: number): number => {
  const from = endOf(blockIndicator, text, start);

  if (from > start || isBreak(text[start])) {
    return indentedBlock(text, column, from)?.end ?? from;
  }

  return lineEnd(text, start);
};

// Past a field's value, or undefined when it does not end within the object.
const fieldEnd = (text: string, start: number, mapping: number): number | undefined => {
  if (mapping >= 0 && openLength(text, start) === 0) return mappingEnd(text, start, mapping);

  if (text.startsWith(marker, start)) return start + marker.length;

  if (openLength(text, start) > 0) {
    const close = closeOf(text, start, false);

    return close > start ? close : undefined;
  }

  if (!isBracketValue(text, start)) return endOf(bareField, text, start);
  const window = text.slice(start, start + MAX_BRACKET);
  const close = scanApart(() => bracketEnd(window, 0));

  return close < window.length ? start + close : undefined;
};

// The column a key starts in, or -1 when its line starts too far back.
const columnOf = (text: string, at: number): number => {
  const from = Math.max(0, at - 256);
  const line = text.slice(from, at).lastIndexOf("\n");

  if (line < 0) return from === 0 ? at : -1;

  return at - from - line - 1;
};

type Field = { readonly label: string; readonly key: number; readonly value: number };

/** The first field after the value at `start` that `wanted` accepts by its key and value, in the same object or YAML mapping. */
const fieldAfter = (
  pair: Pair,
  start: number,
  wanted: (label: string, value: number) => boolean
): Field | undefined => {
  const { text, before } = pair;
  const column = columnOf(text, before);
  const mapping = mappingKey.test(text.slice(Math.max(0, before - 256), before)) ? column : -1;

  for (let at = start, count = 0; count < MAX_FIELDS; count++) {
    const end = fieldEnd(text, at, mapping);
    const next = end === undefined ? at : endOf(fieldGap, text, end);

    if (end === undefined || next === end) return;
    fieldKey.lastIndex = next;
    const match = fieldKey.exec(text);
    const label = match?.[2];

    if (match === null || label === undefined) return;
    const key = next + (match[1]?.length ?? 0);
    const byLine = !text.slice(end, next).includes(",");

    if (byLine && text.slice(end, next).includes("\n") && columnOf(text, key) !== column) return;

    if (wanted(label, fieldKey.lastIndex)) return { label, key, value: fieldKey.lastIndex };
    at = fieldKey.lastIndex;
  }
};

const fieldText = (text: string, start: number): string => {
  const open = openLength(text, start);
  const end = open > 0 ? closeOf(text, start, false) : endOf(nameWord, text, start);

  return text.slice(start + open, Math.max(start + open, end - open));
};

// Unquoted in an object, `key: e.key` and `key: PropertyKey` are code; `DB_PASSWORD` is a name.
const plainName = /^(?:[A-Z0-9_]+|[a-z0-9_-]+)$/;

// Alone to the line's end it is a YAML scalar, where `X-Api-Key` and `adminPassword` are names too.
const scalarName = /[\w-]{1,128}[^\S\r\n]*(?=\r?\n|(?:\\r)?\\n|$)/y;

const namesSecret = (text: string, start: number): boolean => {
  const name = fieldText(text, start);

  if (!sensitive(name)) return false;

  return (
    openLength(text, start) > 0 || plainName.test(name) || endOf(scalarName, text, start) > start
  );
};

/** `{"name":"DB_PASSWORD","type":"env","value":"x"}` and `{"k":"password","v":"x"}` (V-256). */
const laterCredential = (pair: Pair, name: string, start: number): Range | undefined => {
  const { text } = pair;

  if (pair.separator !== ":" || !namesSecret(text, start)) return;
  const wanted = shortName.test(name) ? shortValue : valueField;
  const found = fieldAfter(pair, start, (label) => wanted.test(label));

  if (found === undefined) return;

  const range = pairValue(
    { text, label: found.label, before: found.key, offset: found.value, separator: ":" },
    found.value
  );

  return range === undefined ? undefined : { ...range, later: true };
};

/** `{"value":"x","name":"DB_PASSWORD"}`: the value stands before the name that makes it secret. */
const earlierCredential = (pair: Pair, name: string, start: number): Range | undefined => {
  const { text } = pair;

  if (pair.separator !== ":" || isBreak(text[start])) return;
  const names = shortValue.test(name) ? shortName : nameField;

  const found = fieldAfter(
    pair,
    start,
    (label, value) => names.test(label) && namesSecret(text, value)
  );

  return found === undefined ? undefined : pairValue(pair, start);
};

// What may stand between a multipart field's name and its value: the rest of the part's headers.
const partHeaders =
  /[^\r\n\\]{0,256}(?:(?:\r?\n|(?:\\r)?\\n)[\w-]{1,64}:[^\r\n\\]{0,256}){0,8}(?:\r?\n|(?:\\r)?\\n){2}/y;

const partEnd = /\r?\n--|(?:\\r)?\\n--/g;

/** `form-data; name="password"`, a blank line and the value, up to the next boundary (V-262). */
const partCredential = ({ text, before }: Pair, start: number): Range | undefined => {
  if (!/form-data;[^\r\n]*$/i.test(text.slice(Math.max(0, before - 128), before))) return;

  if (!sensitive(fieldText(text, start))) return;
  const open = openLength(text, start);
  const close = open > 0 ? closeOf(text, start, false) : endOf(nameWord, text, start);
  const value = endOf(partHeaders, text, close);

  return value === close ? undefined : credential(text, value, nextIndex(partEnd, text, value));
};

// Names of a credential or of a plain thing: only a value that looks random is hidden.
const opaqueOnly = /^(?:(?:[\w.-]{0,64}[._-])?(?:seed|salt|sas)|(?:[\w.-]{0,64}\.)?bearer)$/i;

const pinName = /^(?:[\w.-]{0,64}\.)?pin$/i;

/** A name that needs a value of its own shape to be a credential's. */
export const isWeakName = (name: string): boolean => opaqueOnly.test(name) || pinName.test(name);

/** The value at `start` under a name that needs one of its own shape to be a credential (V-529). */
export const weakCredential = (name: string, text: string, start: number): Range | undefined => {
  if (pinName.test(name)) return pinCredential(text, start);

  return opaqueOnly.test(name) ? opaqueCredential(text, start) : undefined;
};

const fieldCredential = (pair: Pair, name: string, start: number): Range | undefined => {
  if (isWeakName(name)) return weakCredential(name, pair.text, start);

  const part = pair.separator === "=" ? partCredential(pair, start) : undefined;

  if (part !== undefined) return part;

  if (nameField.test(name)) {
    return siblingCredential(pair, start) ?? laterCredential(pair, name, start);
  }

  if (shortName.test(name)) return laterCredential(pair, name, start);

  if (valueField.test(name) || shortValue.test(name)) return earlierCredential(pair, name, start);
};

// `key := value` assigns like `=`.
const colonEquals = (pair: Pair): Pair =>
  pair.separator === ":" && pair.text[pair.offset] === "="
    ? { ...pair, separator: "=", offset: pair.offset + 1 }
    : pair;

// `code` and `key` are secret in a query: after `?` or `&`, or before the next `&key=` (V-258).
const queryName = /^(?:code|key)$/i;

const querySeparator = /(?:\?|(?<!&)&(?:(?:amp|#38|#x26);)?|\\u0026)$/i;

const queryValue = /[^\s&=;,"'`<>]{1,512}&(?:amp;)?[\w.%[\]-]{1,128}=/y;

// `?code=<code>` and `?code=${code}` are templates.
const queryStart = /[\w%.~+/-]/;

const isQueryPair = ({ text, before, offset, separator }: Pair, name: string): boolean =>
  separator === "=" &&
  queryName.test(name) &&
  queryStart.test(text[offset] ?? "") &&
  (querySeparator.test(text.slice(Math.max(0, before - 6), before)) ||
    endOf(queryValue, text, offset) > offset);

const pathVariable = /^(?:OLD)?PWD$/;

// `PWD=/home/bob/project`: an absolute path of two or more segments, nothing else.
const workingDirectory = /(?:~|\/[\w.@%+-]+)(?:\/[\w.@%+-]+)+\/?(?=[\s"']|$)/y;

const lineCount = /\d{1,5}(?!\d)/y;

const puttyHeader = /[\w-]{1,64}:/y;

const eachBreak = /\r?\n|(?:\\r)?\\n/g;

/** PuTTY's `Private-Lines: 14`: that many lines after it are the key (V-262). */
const puttyKey = (text: string, start: number): Range | undefined => {
  const end = endOf(lineCount, text, start);
  const count = Number(text.slice(start, end));
  let from = -1;
  let to = end;

  eachBreak.lastIndex = end;

  for (let line = 0; line <= count; line++) {
    const next = eachBreak.exec(text);

    if (line > 0) to = next?.index ?? text.length;

    if (next === null) break;

    if (line === 0) from = eachBreak.lastIndex;

    // Base64 holds no colon: the next header ends the key early, as after a first redaction.
    if (endOf(puttyHeader, text, eachBreak.lastIndex) > eachBreak.lastIndex) break;
  }

  return end === start || from < 0 ? undefined : credential(text, from, to);
};

// What a literal may be followed by: the end of its line or a code or JSON delimiter.
const literalTail = String.raw`(?=[^\S\r\n]{0,64}(?:$|[\r\n;)}\]|]|,(?:\s|$|["'])|\\[nr]))`;

// No value, a switch, or a type in code: `token: null`, `pass: true`, `{ token: string }`.
const emptyLiteral = new RegExp(
  `(?:null|undefined|nil|true|false|string|number|boolean|unknown|any|never|str|bool|int)${literalTail}`,
  "y"
);

// A state, for the names that are also nouns of a flow: `session: started`, `credentials: include`.
const stateWord = new RegExp(
  `(?:ok|on|off|yes|no|none|started|ended|closed|active|enabled|disabled|required|optional|accepted|rejected|include|omit|same-origin|sent|expired|missing|invalid|valid|failed)${literalTail}`,
  "iy"
);

const stateful =
  /(?:^|[_.-])(?:sessions?|auth|authentication|cookies?|credentials?|otp|csrf|xsrf|token)$/i;

const signalName = new RegExp(`SIG[A-Z]{2,8}\\d?${literalTail}`, "y");

// A test runner's count: up to three digits, or any before its `fail: 3` or `skip=0`.
const testCount = new RegExp(
  String.raw`\d{1,3}${literalTail}|\d{1,9}(?=[^\S\r\n]*[,;|]?[^\S\r\n]*(?:fail|skip|todo|total)\w{0,3}[^\S\r\n]*[:=][^\S\r\n]*\d)`,
  "y"
);

// `ssl_key=/etc/ssl/x.key`: where a key is, not the key.
const keyFile = new RegExp(
  String.raw`(?:~|\.{1,2})?(?:/[\w.@%+-]{1,128}){1,32}\.(?:key|pem|pub|crt|cer|p12|pfx|jks)(?=[\s"',;)]|$)`,
  "y"
);

// `password === confirm)`: compared with another name, not with a literal.
const comparison =
  /={1,2}[^\S\r\n]{1,16}[A-Za-z_$][A-Za-z_$.]{0,128}[^\S\r\n]{0,16}(?=\)|&&|\|\||[;?:])/y;

const declaration =
  /(?:^|[\r\n;{}(]|\bexport|\bdeclare)[^\S\r\n]*(?:type|interface|class|enum|struct|namespace)[^\S\r\n]+$/;

const typeBody = /[{|]|[A-Z]\w{0,64}[<.[]/y;

const matches = (pattern: RegExp, text: string, at: number): boolean =>
  endOf(pattern, text, at) > at;

/** A value that is no credential whatever its key says: nothing, a state, a count or a place (V-263). */
const isHarmless = ({ text, before, offset, separator }: Pair, name: string, start: number) => {
  if (matches(emptyLiteral, text, start)) return true;

  if (/^pass$/i.test(name)) return matches(testCount, text, start);

  if (/^sig$/i.test(name)) return matches(signalName, text, start);

  if (/key$/i.test(name)) return matches(keyFile, text, start);

  if (stateful.test(name) && separator === ":" && matches(stateWord, text, start)) return true;

  if (separator !== "=") return false;

  return (
    (/\s/.test(text[offset - 2] ?? "") && matches(comparison, text, offset)) ||
    (/^[A-Z]\w*[a-z]/.test(name) &&
      matches(typeBody, text, start) &&
      declaration.test(text.slice(Math.max(0, before - 32), before)))
  );
};

// `=` inside a padded token can look like a key separator.
const vendorKey = ({ text, label, before }: Pair): Range | undefined => {
  const whole = endOf(paddedToken, text, before);

  if (whole > before) return { start: before, end: whole };

  return vendorToken.test(label) ? { start: before, end: before + label.length } : undefined;
};

/** The range of a credential under the key that `pair` names, if it names one. */
export const pairCredential = (found: Pair): Range | undefined => {
  const { text, label, before } = found;
  const pair = colonEquals(found);
  const keyRange = vendorKey(found);

  if (keyRange !== undefined && keyRange.end > pair.offset) return keyRange;

  const name = keyName(text, label, before);
  const start = valueStart(pair);

  if (/^private-lines$/i.test(name)) return puttyKey(text, start);

  const named = (candidate: string) =>
    sensitiveName(text, candidate.replace(sourceFile, ""), before);

  // `C:\temp\token=` is a path, not an escaped `\t` before `oken`.
  if (!named(name) && (label === name || !named(decodeLabel(label))) && !isQueryPair(pair, name)) {
    return fieldCredential(pair, name, start) ?? keyRange;
  }

  if (sourceFile.test(label) && endOf(location, text, pair.offset) > pair.offset) return keyRange;

  if (pathVariable.test(name) && endOf(workingDirectory, text, start) > start) return keyRange;

  if (isHarmless(pair, name, start)) return keyRange;
  const value = pairValue(pair, start) ?? nextLineCredential(text, start);

  if (keyRange === undefined || value === undefined) return value ?? keyRange;

  return { start: keyRange.start, end: value.end };
};

const encodedEquals = /^(?:=|%(?:25)*3d|\\+u003d|&(?:#0*61|#x0*3d|equals);)$/i;

/** Normalise a percent-encoded, unicode-escaped or HTML-entity separator to the one it encodes. */
export const separatorOf = (sep: string | undefined): string =>
  sep === undefined || encodedEquals.test(sep) ? "=" : ":";
