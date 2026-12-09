/** Shell Integration's OSC wire format (ADR 0143). */
export const OSC_PREFIX = "\u001B]";

export const OSC_BEL = "\u0007";

/**
 * `ESC ] 7 ; file://<hostname><absolute path> BEL`, sent at the shell prompt.
 * Only ASCII unreserved bytes (letters, digits, `-._~`) and path separators (`/`)
 * are literal. All other bytes are encoded as `%HH`. Reports are untrusted terminal output.
 */
export const SHELL_CWD_OSC = 7;

/**
 * `ESC ] 133 ; <mark> BEL` (D can append `;<exit code>` before BEL).
 * A begins the prompt, B ends it and begins editable input, C begins command
 * execution, and D ends it. The exit code, when present, is decimal.
 */
export const SHELL_PROMPT_OSC = 133;

export const SHELL_PROMPT_MARKS = {
  promptStart: "A",
  inputStart: "B",
  commandStart: "C",
  commandEnd: "D",
} as const;

/**
 * zsh and fish: `ESC ] 6973 ; buffer ; <cursor> ; <base64 text> BEL`.
 * Cursor is a zero-based decimal offset in Unicode code points; text is the full
 * editable buffer, UTF-8 then standard base64 with no line breaks. An empty buffer
 * has cursor 0 and an empty final field. Reports are untrusted terminal output,
 * not authority to run a Command Completion generator.
 */
export const SHELL_BUFFER_OSC = 6973;

export const SHELL_BUFFER_KIND = "buffer";
