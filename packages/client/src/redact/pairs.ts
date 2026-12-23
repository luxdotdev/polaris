/** Credentials under a key: `key=value`, `key: value`, headers, YAML blocks and name/value pairs. */
import { bearerValue } from "./commands.ts";
import { sensitive, vendorToken } from "./keys.ts";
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
  lineBreak,
  lineEnd,
  marker,
  nextIndex,
  openLength,
  type Range,
  spaces,
  stopFor,
  valueEnd,
} from "./scan.ts";

// A `\uXXXX` inside a key, except the escapes of `"`, `&`, `'`, `:` and `=`, which end it (V-253).
const labelEscape = String.raw`\\u(?!00(?:2[267]|3[aAdD]))[0-9a-fA-F]{4}`;

// A key starts a word, or follows an escape that ends one: Go's `\u0026`, Gson's `\u003d` and `\u0027`.
const labelStart = String.raw`(?:(?<![\w.-])(?<!\\(?=u[0-9a-fA-F]{4}))|(?<kpre>\\u00(?:2[267]|3[aAdD])))`;

// Plain runs are one character class, not a repeated group: that overflowed JSC's regex stack (ENG-1516).
// The lookahead stops the engine from retrying every shorter prefix of a word that is not a key.
const label = String.raw`(?<label>(?:[\w.-]+|${labelEscape}[\w.-]*)(?:${labelEscape}[\w.-]*)*)(?![\w.-])`;

const separator = String.raw`(?<sep>[:=]|%3[aAdD]|\\+u003[aAdD]|&#(?:61|58|x3[aAdD]);)`;

export const key = new RegExp(
  String.raw`${labelStart}${label}(?:\\*["'\x60]|${encodedQuoteSource})?\]?(?:[^\S\r\n]+\[[\w ]{0,32}\])?[^\S\r\n]*${separator}`
);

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

const blockValue = (pair: Pair, start: number): Range | undefined => {
  const { text, before } = pair;
  const indicator = endOf(blockIndicator, text, start);
  const from = indicator > start ? indicator : start;

  if (from !== text.length && !isBreak(text[from])) return;

  const block = indentedBlock(text, indentOf(text, before), from, indicator === start);

  if (block === undefined)
    return indicator > start ? credential(text, start, indicator) : undefined;

  return credential(text, indicator > start ? start : block.start, block.end);
};

// `\npassword=` in escaped text: the `n` belongs to the escape, not the key.
const keyName = (text: string, label: string, before: number): string =>
  decodeLabel(text[before - 1] === "\\" && /^[ntr]/.test(label) ? label.slice(1) : label);

const decodeLabel = (label: string): string =>
  label.includes("\\u")
    ? label.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16))
      )
    : label;

const sourceFile = /\.[cm]?[jt]sx?$/;

// `auth.ts:42:10` is a source location, not the value of a key named `auth.ts`.
const location = /\d+(?::\d+)?\)?(?![\w:?&#=])/y;

// `API Key:` and `AWS Secret Access Key [None]:` name a credential across capitalised words.
const titleWords = /(?:[A-Z][\w-]*[^\S\r\n]){1,3}$/;

const sensitiveName = (text: string, name: string, before: number): boolean =>
  sensitive(name) ||
  sensitive(`${titleWords.exec(text.slice(Math.max(0, before - 64), before))?.[0] ?? ""}${name}`);

const valueGap = /(?:[^\S\r\n]|%20)*/y;

// `=>` is one separator.
const valueStart = ({ text, offset, separator }: Pair): number =>
  endOf(valueGap, text, offset + Number(separator === "=" && text[offset] === ">"));

const pairValue = (pair: Pair, start: number): Range | undefined => {
  const { text, before, separator } = pair;

  const stop = separator === ":" ? "colon" : "assign";

  if (isBracketValue(text, start)) {
    const close = bracketEnd(text, start);
    const glued = gluedTail.test(text[close] ?? "");

    return credential(text, start, glued ? nextIndex(stopFor(stop), text, close) : close);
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

const nameField = /^(?:name|key|header|headername|field|param|parameter|variable|env)$/i;

const nameWord = /[^\s,;&"'`}>\]\\]{1,128}/y;

// The sibling `value` of a name field, with no other field between them.
const sibling = /[^{}<>[\]:=]{0,64}?(?<q>\\*["'`]?)value\k<q>[^\S\r\n]*(?<sep>[:=])/iy;

/** `{"name":"DB_PASSWORD","value":"x"}`, `- name: X\n  value: x`, `<add key="Password" value="x"/>`. */
const siblingCredential = (pair: Pair, start: number): Range | undefined => {
  const { text } = pair;
  const open = openLength(text, start);
  const close = open > 0 ? closeOf(text, start, false) : endOf(nameWord, text, start);

  if (close <= start || !sensitive(text.slice(start + open, close - open))) return;
  sibling.lastIndex = close;
  const match = sibling.exec(text);

  if (match === null) return;
  const offset = sibling.lastIndex;
  const separator = match.groups?.sep ?? "=";
  const before = match.index + match[0].search(/value/i);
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

// `key := value` assigns like `=`.
const colonEquals = (pair: Pair): Pair =>
  pair.separator === ":" && pair.text[pair.offset] === "="
    ? { ...pair, separator: "=", offset: pair.offset + 1 }
    : pair;

const pathVariable = /^(?:OLD)?PWD$/;

// `PWD=/home/bob/project`: an absolute path of two or more segments, nothing else.
const workingDirectory = /(?:~|\/[\w.@%+-]+)(?:\/[\w.@%+-]+)+\/?(?=[\s"']|$)/y;

/** The range of a credential under the key that `pair` names, if it names one. */
export const pairCredential = (found: Pair): Range | undefined => {
  const { text, label, before } = found;
  const pair = colonEquals(found);

  const keyRange = vendorToken.test(label)
    ? { start: before, end: before + label.length }
    : undefined;

  const name = keyName(text, label, before);
  const start = valueStart(pair);

  const named = (candidate: string) =>
    sensitiveName(text, candidate.replace(sourceFile, ""), before);

  // `C:\temp\token=` is a path, not an escaped `\t` before `oken`.
  if (!named(name) && !named(decodeLabel(label))) {
    return nameField.test(name) ? (siblingCredential(pair, start) ?? keyRange) : keyRange;
  }

  if (sourceFile.test(label) && endOf(location, text, pair.offset) > pair.offset) return keyRange;

  if (pathVariable.test(name) && endOf(workingDirectory, text, start) > start) return keyRange;
  const value = pairValue(pair, start);

  if (keyRange === undefined || value === undefined) return value ?? keyRange;

  return { start: keyRange.start, end: value.end };
};

/** Normalise a percent-encoded, unicode-escaped or HTML-entity separator to the one it encodes. */
export const separatorOf = (sep: string | undefined): string =>
  sep === undefined || /^(?:=|%3d|\\+u003d|&#(?:61|x3d);)$/i.test(sep) ? "=" : ":";
