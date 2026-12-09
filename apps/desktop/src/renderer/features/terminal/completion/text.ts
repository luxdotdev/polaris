/**
 * Command Completion's text arithmetic (ADR 0143): the prompt reader counts code
 * points, `@polaris/command-completion` counts UTF-16 units, the PTY takes bytes.
 */
import type { Suggestion } from "@polaris/command-completion";

/** DEL: what xterm sends for Backspace, so every shell's line editor erases one character. */
export const BACKSPACE = "\u007F";

/** VT220 Delete: erases the character under the cursor in zsh, bash and fish. */
export const DELETE_FORWARD = "\u001B[3~";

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

/** A finished word gets a space, so the next one can be typed; a path or `--opt=` keeps going. */
const needsSpace = (suggestion: Suggestion, text: string) =>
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

  return {
    start: Math.min(suggestion.replaceStart, cursor),
    end: Math.max(suggestion.replaceEnd, cursor),
    word,
    text: needsSpace(suggestion, word) ? `${word} ` : word,
  };
};

/**
 * What accepting writes to the PTY: backspaces over the typed part, deletes over the
 * rest of the word after the cursor, then the text.
 */
export const acceptInput = (line: string, cursor: number, suggestion: Suggestion) => {
  const { start, end, text } = replacementOf(line, cursor, suggestion);
  const before = codePointLength(line.slice(start, cursor));
  const after = codePointLength(line.slice(cursor, end));

  return BACKSPACE.repeat(before) + DELETE_FORWARD.repeat(after) + text;
};

/** The word under the cursor already equals the suggestion, so Enter belongs to the shell. */
export const wordIsSelection = (line: string, cursor: number, suggestion: Suggestion) => {
  const { start, word } = replacementOf(line, cursor, suggestion);

  return line.slice(start, cursor) === word;
};
