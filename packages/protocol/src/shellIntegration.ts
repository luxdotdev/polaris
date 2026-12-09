/** Shell Integration's OSC wire format (ADR 0143). */
export const OSC_PREFIX = "\u001B]";

export const OSC_BEL = "\u0007";

/** Last field of every Shell Integration payload, a random 128-bit lowercase hex value. */
export const SHELL_NONCE_FIELD = ";polaris-nonce=";

export const SHELL_NONCE_PATTERN = /^[0-9a-f]{32}$/;

/** Returns the original OSC payload only when it carries the expected Terminal's nonce. */
export const authenticateShellPayload = (
  payload: string,
  nonce: string | undefined
): string | null => {
  if (nonce === undefined || !SHELL_NONCE_PATTERN.test(nonce)) return null;
  const suffix = SHELL_NONCE_FIELD + nonce;

  if (!payload.endsWith(suffix)) return null;
  const data = payload.slice(0, -suffix.length);

  return data.includes(SHELL_NONCE_FIELD) ? null : data;
};

/**
 * `ESC ] 7 ; file://<hostname><absolute path> ; polaris-nonce=<nonce> BEL`, sent at the shell prompt.
 * Only ASCII unreserved bytes (letters, digits, `-._~`) and path separators (`/`)
 * are literal. All other bytes are encoded as `%HH`.
 */
export const SHELL_CWD_OSC = 7;

/**
 * `ESC ] 133 ; <mark> ; polaris-nonce=<nonce> BEL` (D can add an exit code before the nonce).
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
 * zsh: `ESC ] 6973 ; buffer ; <cursor> ; <base64 text> ; polaris-nonce=<nonce> BEL`.
 * Cursor is a zero-based decimal offset in Unicode code points; text is the full
 * editable buffer, UTF-8 then standard base64 with no line breaks. An empty buffer
 * has cursor 0 and an empty base64 field.
 */
export const SHELL_BUFFER_OSC = 6973;

export const SHELL_BUFFER_KIND = "buffer";
