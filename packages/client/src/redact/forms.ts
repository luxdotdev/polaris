/** Credentials in fixed forms: userinfo, XML elements, Bearer tokens, SQL, calls and tuples. */
import { sensitive } from "./keys.ts";
import {
  closeOf,
  credential,
  endOf,
  lineEnd,
  marker,
  type Range,
  spaces,
  valueEnd,
} from "./scan.ts";

// `//user:pass@host` and scheme-less `user:pass@host:port` or `user:pass@host/path`.
export const userinfo =
  /(?<![\w.:/@-])(?:\/\/[^\s/?#@:]{0,256}:|[\w.-]{1,256}:(?=[^\s@/?#:]{1,256}@[\w-]+(?:\.[\w-]+)*(?::\d|\/)))/;

export const xml = /<(?<xml>[\w.-]{1,64})>/;

export const sql = /\b(?:PASSWORD|IDENTIFIED[^\S\r\n]+BY)(?=[^\S\r\n])/;

export const bearer = /\b(?:Bearer|Basic)(?=[^\S\r\n]+[A-Za-z0-9+/_=.~-])/i;

export const call =
  /(?<call>(?<![\w.$])[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\([^\S\r\n]*(?=\\*["'`])/;

export const tuple = /(?<tq>\\*["'])(?<tlabel>[\w.-]{1,128})\k<tq>[^\S\r\n]*,[^\S\r\n]*(?=\k<tq>)/;

export const userinfoCredential = (text: string, match: RegExpExecArray, offset: number) => {
  const password = match[0].startsWith("//") ? /[^\s@/?#]{1,256}@/y : /[^\s@/?#:]{1,256}@/y;
  const end = endOf(password, text, offset);

  return end > offset ? credential(text, offset, end - 1) : undefined;
};

const closingTag = /<\/[^\S\r\n]*([\w.-]{1,64})/g;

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

export const xmlCredential = (text: string, name: string, offset: number) =>
  sensitive(name) ? credential(text, offset, elementEnd(text, name, offset)) : undefined;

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

const bearerToken = /[A-Za-z0-9+/_.~-]+=*/y;

export const bearerCredential = (text: string, match: RegExpExecArray, offset: number) => {
  const start = endOf(spaces, text, offset);
  const end = endOf(bearerToken, text, start);

  if (text.startsWith(marker, start)) return credential(text, start, valueEnd(text, start, "word"));

  return looksLikeCredential(match[0], text.slice(start, end))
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
