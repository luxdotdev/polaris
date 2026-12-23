/** Credentials in fixed forms: userinfo, XML elements, Bearer tokens, SQL, calls and tuples. */
import { sensitive } from "./keys.ts";
import {
  closeOf,
  credential,
  endOf,
  lineEnd,
  marker,
  type Range,
  recent,
  spaces,
  valueEnd,
} from "./scan.ts";

// `//user:pass@host` and scheme-less `user:pass@host:port` or `user:pass@host/path`.
export const userinfo =
  /(?<![\w.:/@-])(?:\/\/[^\s/?#@:]{0,256}:|[\w.-]{1,256}:(?=[^\s@/?#:]{1,256}@[\w-]+(?:\.[\w-]+)*(?::\d|\/)))/;

// `<password>`, `<wsse:Password Type="…">`, `<password value="…"/>`: the match ends after the name.
export const xml = /<(?:[\w.-]{1,64}:)?(?<xml>[\w.-]{1,64})(?=(?<xattrs>\s[^<>]{0,1024})?>)/;

export const sql = /\b(?:PASSWORD|IDENTIFIED[^\S\r\n]+BY)(?=[^\S\r\n])/;

export const bearer = /\b(?:Bearer|Basic)(?=[^\S\r\n]+[A-Za-z0-9+/_=.~-])/i;

// A dotted name as one character class: a repeated group overflowed the regex stack (ENG-1516).
export const call = /(?<call>(?<![\w.$])[A-Za-z_$][\w$.]*)\([^\S\r\n]*(?=\\*["'`])/;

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

const valueAttribute = /(?:^|\s)value\s*=/i;

const nameAttribute = /(?:^|\s)(?:name|key)\s*=\s*(?:"([^"]{1,128})"|'([^']{1,128})')/i;

/** `name="password"` or `key='token'` among the attributes: its `value` sibling is the secret. */
export const namesSecret = (attributes: string): boolean => {
  const named = nameAttribute.exec(attributes);

  return named !== null && sensitive(named[1] ?? named[2] ?? "");
};

// `<param name="password">x</param>`: an element named by its attribute, with no `value` beside it.
const namedByAttribute = (attributes: string): boolean => {
  if (valueAttribute.test(attributes)) return false;
  const named = nameAttribute.exec(attributes);

  return named !== null && sensitive(named[1] ?? named[2] ?? "");
};

const attributeAssignment = /[\w:.-]\s*=/;

const gluedValue = /[^\s)\]>,;:.({|'"`\\]/y;

// `resume <session id>, 40 rows` is text: no attribute, no closer, and nothing glued to its `>`.
const isPlaceholder = (text: string, name: string, attrs: string, content: number): boolean => {
  if (/^\s*\/?$/.test(attrs) || attributeAssignment.test(attrs)) return false;

  if (endOf(gluedValue, text, content) > content) return false;

  return [...text.slice(content, content + 1024).matchAll(closingTag)].every(
    (closer) => closer[1]?.toLowerCase() !== name.toLowerCase()
  );
};

/** A sensitive element's content; self-closing or with a `value` attribute, its attributes too. */
export const xmlCredential = (
  text: string,
  name: string,
  attributes: string | undefined,
  offset: number
): Range | undefined => {
  const attrs = attributes ?? "";
  const content = offset + attrs.length + 1;
  const selfClosing = attrs.endsWith("/");

  if (!sensitive(name) && (selfClosing || !namedByAttribute(attrs))) return;

  if (isPlaceholder(text, name, attrs, content)) return;

  if (selfClosing) return credential(text, offset + 1, content - 2);
  const end = elementEnd(text, name, content);

  // The attributes are kept here; the caller scans them like any other text.
  if (!valueAttribute.test(attrs)) return credential(text, content, end);

  // Both hold a value: hide to the end of the closing tag's line, which a second pass leaves alone.
  return credential(text, offset + 1, end > content ? lineEnd(text, end) : content - 1);
};

const opensValue = /[\r\n"'`\\:=([{,>][^\S\r\n]{0,16}$/;

const closesValue = /[^\S\r\n]{0,16}(?:$|[\r\n"'`\\)\]},;<])/y;

// `bearer abcdefghi` as a whole value: nothing but the scheme and its token between delimiters.
const standsAlone = (text: string, index: number, end: number): boolean => {
  if (index > 0 && !opensValue.test(text.slice(Math.max(0, index - 17), index))) return false;

  return endOf(closesValue, text, end) > end || end === text.length;
};

// Prose says "a basic example"; a credential has a token shape, or follows the HTTP spelling.
const looksLikeCredential = (scheme: string, token: string): boolean => {
  if (token.length >= 32) return true;

  if (/^(?:Bearer|Basic)$/.test(scheme) && token.length >= 6 && /[0-9+/=_~.-]/.test(token)) {
    return true;
  }

  return (
    token.length >= 8 &&
    (/[0-9+/=_~]/.test(token) || /[a-z].*[A-Z]|[A-Z].*[a-z].*[A-Z]/.test(token))
  );
};

// HTTP scheme names are case-insensitive, and an opaque token may be letters only (V-248).
const wholeValue = (text: string, index: number, start: number, end: number): boolean => {
  const length = end - start;
  const tokenLike = length >= 8 || (length >= 6 && /[0-9+/=_~.-]/.test(text.slice(start, end)));

  return tokenLike && standsAlone(text, index, end);
};

const bearerToken = /[A-Za-z0-9+/_.~-]+=*/y;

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
  const end = endOf(bearerToken, text, start);

  if (text.startsWith(marker, start)) return credential(text, start, valueEnd(text, start, "word"));

  return looksLikeCredential(match[0], text.slice(start, end)) ||
    wholeValue(text, match.index, start, end)
    ? credential(text, match.index, end)
    : undefined;
};

const sqlAssign = /(?:FOR[^\S\r\n]+[^\s=]{1,256}[^\S\r\n]*)?=[^\S\r\n]*/iy;

// SQL quotes a password; prose such as "password is required" names one without giving it.
const sqlValue = /["'`=]|FOR[^\S\r\n]|\[redacted\]/iy;

export const sqlCredential = (text: string, match: RegExpExecArray, offset: number) => {
  const after = endOf(spaces, text, offset);

  if (!/^IDENTIFIED/i.test(match[0]) && endOf(sqlValue, text, after) === after) return;
  const start = endOf(sqlAssign, text, after);

  return credential(text, start, valueEnd(text, start, "sql"));
};

const netrcEntry =
  /(?:\bmachine\s+\S+|\bdefault\s+login\s+\S+)\s+(?:(?:login|account)\s+\S+\s+){0,2}$/;

/** netrc's `machine host login bob password x`: the word after `password` (V-251). */
export const netrcCredential = (text: string, match: RegExpExecArray, offset: number) => {
  if (match[0] !== "password" || !netrcEntry.test(recent(text, match.index))) return;
  const start = endOf(spaces, text, offset);

  return credential(text, start, valueEnd(text, start, "word"));
};

// Getters and factories take a credential's name, not the credential.
const nameVerb =
  /^(?:get|has|delete|remove|find|load|read|fetch|lookup|describe|list|create|generate|rotate|require|use)(?=[A-Z_]|$)/;

/** `setPassword("x")`, `password('x')`, `.withToken("x")`: the first quoted argument. */
export const callCredential = (text: string, name: string, offset: number): Range | undefined => {
  const last = name.slice(name.lastIndexOf(".") + 1);

  if (nameVerb.test(last) || !sensitive(last)) return;
  const close = closeOf(text, offset, false);

  return credential(text, offset, close > offset ? close : lineEnd(text, offset));
};

/** `["password", "x"]` and argv text `[…, "--password", "x"]`: the element after a credential name. */
export const tupleCredential = (text: string, label: string, index: number, offset: number) => {
  if (!sensitive(label)) return;

  const opener = text
    .slice(Math.max(0, index - 64), index)
    .trimEnd()
    .at(-1);

  if (opener !== "[" && !label.startsWith("-")) return;
  const close = closeOf(text, offset, false);

  return credential(text, offset, close > offset ? close : lineEnd(text, offset));
};
