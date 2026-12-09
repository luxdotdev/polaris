/**
 * Command Completion's text arithmetic (ADR 0143): the prompt reader counts code
 * points, `@polaris/command-completion` counts UTF-16 units, the PTY takes bytes.
 */
import { tokenize, type Suggestion } from "@polaris/command-completion";

/** DEL: what xterm sends for Backspace, so every shell's line editor erases one character. */
export const BACKSPACE = "\u007F";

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

/**
 * Accepting only backspaces, so it can't replace text after the cursor: no shell's
 * line editor reliably takes a forward delete (ADR 0143, Keys).
 */
export const acceptable = (cursor: number, suggestion: Suggestion) =>
  suggestion.replaceEnd <= cursor;

/** What accepting writes to the PTY: backspaces over the typed part, then the text. */
export const acceptInput = (line: string, cursor: number, suggestion: Suggestion) => {
  const { start, text } = replacementOf(line, cursor, suggestion);

  return BACKSPACE.repeat(codePointLength(line.slice(start, cursor))) + text;
};

/** The whole replaced span already equals the suggestion, so Enter belongs to the shell. */
export const wordIsSelection = (line: string, cursor: number, suggestion: Suggestion) => {
  const { start, end, word } = replacementOf(line, cursor, suggestion);

  return line.slice(start, end) === word;
};
