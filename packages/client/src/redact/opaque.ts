/** Narrow lookahead for names that can precede ordinary words or credentials. */
import { credential, endOf, isQuote, type Range, spaces } from "./scan.ts";

const opaqueWord = /[A-Za-z0-9][A-Za-z0-9_-]{11,255}(?=$|[\s"'`),;\]}])/y;

const nonCredential = /^(?:[\da-f-]+$|sha(?:1|256|384|512)-)/i;

const mixed = (word: string) => /[a-z]/.test(word) && /[A-Z]/.test(word) && /\d/.test(word);

/** A bounded, mixed-case word with digits, excluding hashes, UUIDs and compound paths. */
export const opaqueCredential = (text: string, start: number): Range | undefined => {
  const quote = text[start];
  const from = isQuote(quote) ? start + 1 : start;
  const end = endOf(opaqueWord, text, from);

  if (end === from || (from !== start && text[end] !== quote)) return;
  const word = text.slice(from, end);

  if (!mixed(word) || nonCredential.test(word)) return;

  return credential(text, from, end);
};

const pinValue = /\d{4,8}(?=$|[\s),;\]}])/y;

export const pinCredential = (text: string, start: number): Range | undefined =>
  credential(text, start, endOf(pinValue, text, start)) ?? opaqueCredential(text, start);

export const spacedLabel =
  /(?:token|secret|auth_token|passwd|vault[ \t]{1,32}login|ENV[ \t]{1,32}NPM_TOKEN)(?=[ \t])/;

export const spacedCredential = (text: string, offset: number): Range | undefined =>
  opaqueCredential(text, endOf(spaces, text, offset));

/** An authenticate call whose only argument is a literal token, not a user or scheme. */
export const singleAuthCredential = (text: string, start: number): Range | undefined => {
  if (!isQuote(text[start])) return;
  const range = opaqueCredential(text, start);

  return range !== undefined && text[endOf(spaces, text, range.end + 1)] === ")"
    ? range
    : undefined;
};
