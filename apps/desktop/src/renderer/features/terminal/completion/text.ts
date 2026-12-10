/**
 * Command Completion's text arithmetic (ADR 0143): the prompt reader counts code
 * points, `@polaris/command-completion` counts UTF-16 units, the accept request UTF-8.
 */
import { tokenize, type Suggestion } from "@polaris/command-completion";
import type { ShellAcceptRequest } from "@polaris/protocol";

const CURSOR_MARK = "{cursor}";

/** The UTF-16 index of the `codePoints`-th code point of `text`. */
export const utf16Index = (text: string, codePoints: number) => {
  let index = 0;

  for (let seen = 0; seen < codePoints && index < text.length; seen++) {
    const code = text.codePointAt(index) ?? 0;

    index += code > 0xffff ? 2 : 1;
  }

  return index;
};

export const codePointLength = (text: string) => {
  let count = 0;

  for (const _ of text) count++;

  return count;
};

/**
 * A finished word gets a space, so the next one can be typed; a path, `--opt=` or a
 * word inside an open quote keeps going.
 */
const needsSpace = (suggestion: Suggestion, text: string, quoted: boolean) =>
  !quoted &&
  suggestion.kind !== "folder" &&
  !text.endsWith("/") &&
  !text.endsWith("=") &&
  !suggestion.insertValue.includes(CURSOR_MARK);

/** What replaces `[start, end)` of the line, offsets in UTF-16 units. */
export interface Replacement {
  readonly start: number;
  readonly end: number;
  /** The inserted word, without the trailing space. */
  readonly word: string;
  readonly text: string;
}

/** Where accepting `suggestion` writes, `cursor` in UTF-16 units. */
export const replacementOf = (
  line: string,
  cursor: number,
  suggestion: Suggestion
): Replacement => {
  const word = suggestion.insertValue.replace(CURSOR_MARK, "");
  const quoted = tokenize(line, cursor).currentToken.quote !== null;

  return {
    start: Math.min(suggestion.replaceStart, cursor),
    end: Math.max(suggestion.replaceEnd, cursor),
    word,
    text: needsSpace(suggestion, word, quoted) ? `${word} ` : word,
  };
};

/** An accept request replaces only text before the cursor, so the rest of the word would stay. */
export const acceptable = (cursor: number, suggestion: Suggestion) =>
  suggestion.replaceEnd <= cursor;

const previousCodePoint = (text: string, index: number) => {
  const code = text.codePointAt(index - 2) ?? 0;

  return Math.max(0, index - (code > 0xffff ? 2 : 1));
};

/**
 * The accept requests for `suggestion`, widest first: expected text from the start of the
 * line, then from the start of the replaced word (one code point earlier when it's empty).
 */
export const acceptRequestsOf = (
  line: string,
  cursor: number,
  suggestion: Suggestion
): ReadonlyArray<ShellAcceptRequest> => {
  const { start, word, text } = replacementOf(line, cursor, suggestion);
  const before = line.slice(0, cursor);
  const narrow = start === cursor ? previousCodePoint(before, start) : start;

  return [...new Set([0, narrow])].flatMap((from) => {
    const expected = before.slice(from);

    if (expected === "") return [];

    return [{ expected, replacement: before.slice(from, start) + word, separator: text !== word }];
  });
};

/** The whole replaced span already equals the suggestion, so Enter belongs to the shell. */
export const wordIsSelection = (line: string, cursor: number, suggestion: Suggestion) => {
  const { start, end, word } = replacementOf(line, cursor, suggestion);

  return line.slice(start, end) === word;
};
