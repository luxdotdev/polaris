/** Shell Integration's OSC wire format (ADR 0144). */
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

/**
 * `ESC ] 6973 ; accept ; 1 ; polaris-nonce=<nonce> BEL`, sent with every prompt (before its
 * `133;A`) by a shell that has bound the accept request below. It holds until the next
 * authenticated `133;C`. Without it for the current prompt the Client must not send an accept
 * request: Tab and Enter go to the shell unchanged and a click on a suggestion does nothing.
 * A shell announces it only after the binding succeeded in every keymap it has.
 */
export const SHELL_ACCEPT_KIND = "accept";

export const SHELL_ACCEPT_VERSION = 1;

/** True for the authenticated OSC 6973 payload that announces accept requests of this version. */
export const announcesShellAccept = (payload: string): boolean =>
  payload === `${SHELL_ACCEPT_KIND};${SHELL_ACCEPT_VERSION}`;

/**
 * The accept request (ADR 0144): how the Client asks the shell to insert a Command Completion
 * suggestion. It is written to the PTY as input, in one write, and is the only thing an accept
 * (Tab, Enter or a click) writes: no backspaces, no text, no carriage return. An accept by Enter
 * is this same request, so it can never run the line.
 *
 * Wire form, at most {@link SHELL_ACCEPT_MAX_LENGTH} bytes, all printable ASCII after ESC:
 *
 *     ESC [ = 6 9 7 3 ; <body> _
 *
 * It is a well-formed CSI with the private marker `=`, which no keyboard, mouse or terminal
 * report uses (xterm.js 6 and every terminfo key capability were checked), and the final byte
 * `_` ends it. The body holds bytes as pairs of the sixteen CSI parameter characters
 * `0123456789:;<=>?` (0x30 plus the nibble, high nibble first), so mapping `:;<=>?` to `abcdef`
 * turns it into plain lowercase hex. The bytes are, in order:
 *
 * | Bytes | Field |
 * |---|---|
 * | 1 | version, {@link SHELL_ACCEPT_VERSION} |
 * | 1 | flags: bit 0 asks for a separator; the other bits are zero |
 * | 16 | the Terminal's nonce |
 * | 2 | byte length of the expected text, big-endian |
 * | n | expected text, UTF-8 |
 * | rest | replacement, UTF-8 |
 *
 * The expected text is what the Client believes is immediately before the cursor: the token
 * being completed and the text before it, back to the start of the line when it fits. The
 * replacement stands in for all of it, so it repeats the part that stays. Both are non-empty
 * and hold no control characters (categories Cc, Zl and Zp) and no lone surrogates.
 *
 * What a shell must do (zsh, bash and fish alike):
 *
 * 1. Bind the introducer in every keymap to one function. Never bind anything shorter.
 * 2. Read the following characters without echo, one at a time, stopping at the first
 *    character outside the body alphabet or when the whole request would pass the length cap.
 *    Unless that character is `_`, drop the request. After a stray control byte zsh and Bash
 *    also read on to the `_` or a pause, so the rest is never typed on the line (V-170).
 * 3. Decode strictly, as {@link decodeShellAcceptRequest} does: any other version, flag, length,
 *    encoding or nonce drops the request. Compare the nonce with the shell's own copy.
 * 4. Compare the expected text with the characters immediately before the cursor in the line
 *    editor's own buffer, code point for code point, with no trimming, case folding or
 *    normalization. If they differ, drop the request.
 * 5. Otherwise replace exactly those characters with the replacement and put the cursor after
 *    it. With the separator flag, the cursor then moves past one space: over the space already
 *    after the cursor when there is one, otherwise a space is inserted. Text after the cursor is
 *    otherwise kept. Then redraw the line. {@link applyShellAcceptRequest} is the reference.
 *
 * A dropped request changes nothing and is silent. In every case the shell prints nothing of
 * its own (no message, no bell), never runs or accepts the line, and treats the payload as
 * data only: it is never passed to `eval`, `source`, `print -P`, prompt or parameter expansion,
 * history expansion or a format string. Decoding needs no external program.
 */
export const SHELL_ACCEPT_INTRODUCER = "\u001B[=6973;";

export const SHELL_ACCEPT_TERMINATOR = "_";

/** The whole request, introducer and terminator included. Under macOS's 1024-byte tty input queue. */
export const SHELL_ACCEPT_MAX_LENGTH = 1024;

const ACCEPT_HEADER_BYTES = 20;

/** The most UTF-8 bytes the expected text and the replacement may take together. */
export const SHELL_ACCEPT_MAX_TEXT_BYTES = Math.floor(
  (SHELL_ACCEPT_MAX_LENGTH -
    SHELL_ACCEPT_INTRODUCER.length -
    SHELL_ACCEPT_TERMINATOR.length -
    ACCEPT_HEADER_BYTES * 2) /
    2
);

const ACCEPT_SEPARATOR_FLAG = 1;

const ACCEPT_BODY_PATTERN = /^(?:[0-9:;<=>?]{2})+$/;

const ACCEPT_UNSAFE_TEXT = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;

export interface ShellAcceptRequest {
  /** The text the Client believes is immediately before the cursor. */
  readonly expected: string;
  /** What replaces the expected text. */
  readonly replacement: string;
  /** Whether the cursor ends one space past the replacement. */
  readonly separator: boolean;
}

/** The line editor's buffer, split at the cursor. */
export interface ShellLine {
  readonly before: string;
  readonly after: string;
}

const isAcceptText = (text: string): boolean => text !== "" && !ACCEPT_UNSAFE_TEXT.test(text);

const toBody = (bytes: Uint8Array): string => {
  let body = "";

  for (const byte of bytes) body += String.fromCharCode(0x30 + (byte >> 4), 0x30 + (byte & 0xf));

  return body;
};

const nonceBody = (nonce: string): string =>
  nonce.replaceAll(/[a-f]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0x27));

/** The accept request's bytes for the PTY, or null when it can't be expressed within the contract. */
export const encodeShellAcceptRequest = (
  request: ShellAcceptRequest,
  nonce: string
): string | null => {
  if (!SHELL_NONCE_PATTERN.test(nonce)) return null;

  if (!isAcceptText(request.expected) || !isAcceptText(request.replacement)) return null;
  const encoder = new TextEncoder();
  const expected = encoder.encode(request.expected);
  const replacement = encoder.encode(request.replacement);

  if (expected.length + replacement.length > SHELL_ACCEPT_MAX_TEXT_BYTES) return null;
  const flags = request.separator ? ACCEPT_SEPARATOR_FLAG : 0;

  return (
    SHELL_ACCEPT_INTRODUCER +
    toBody(Uint8Array.of(SHELL_ACCEPT_VERSION, flags)) +
    nonceBody(nonce) +
    toBody(Uint8Array.of(expected.length >> 8, expected.length & 0xff)) +
    toBody(expected) +
    toBody(replacement) +
    SHELL_ACCEPT_TERMINATOR
  );
};

const acceptBody = (sequence: string): string | null => {
  if (sequence.length > SHELL_ACCEPT_MAX_LENGTH) return null;

  if (!sequence.startsWith(SHELL_ACCEPT_INTRODUCER)) return null;

  if (!sequence.endsWith(SHELL_ACCEPT_TERMINATOR)) return null;

  const body = sequence.slice(
    SHELL_ACCEPT_INTRODUCER.length,
    sequence.length - SHELL_ACCEPT_TERMINATOR.length
  );

  return ACCEPT_BODY_PATTERN.test(body) ? body : null;
};

const fromBody = (body: string): Uint8Array => {
  const bytes = new Uint8Array(body.length / 2);

  for (let index = 0; index < bytes.length; index++) {
    bytes[index] =
      ((body.charCodeAt(index * 2) & 0xf) << 4) | (body.charCodeAt(index * 2 + 1) & 0xf);
  }

  return bytes;
};

const acceptText = (bytes: Uint8Array): string | null => {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

    return isAcceptText(text) ? text : null;
  } catch {
    return null;
  }
};

/**
 * Returns the request only when the sequence is exactly one well-formed accept request carrying
 * the expected Terminal's nonce. Anything else, including a trailing or leading byte, is null.
 */
export const decodeShellAcceptRequest = (
  sequence: string,
  nonce: string | undefined
): ShellAcceptRequest | null => {
  if (nonce === undefined || !SHELL_NONCE_PATTERN.test(nonce)) return null;
  const body = acceptBody(sequence);

  if (body === null || body.length < ACCEPT_HEADER_BYTES * 2) return null;

  if (body.slice(4, 36) !== nonceBody(nonce)) return null;
  const bytes = fromBody(body);
  const view = new DataView(bytes.buffer);
  const flags = view.getUint8(1);

  if (view.getUint8(0) !== SHELL_ACCEPT_VERSION || flags > ACCEPT_SEPARATOR_FLAG) return null;
  const textStart = ACCEPT_HEADER_BYTES;
  const replacementStart = textStart + view.getUint16(18);

  if (replacementStart > bytes.length) return null;
  const expected = acceptText(bytes.subarray(textStart, replacementStart));
  const replacement = acceptText(bytes.subarray(replacementStart));

  if (expected === null || replacement === null) return null;

  return { expected, replacement, separator: flags === ACCEPT_SEPARATOR_FLAG };
};

/** What a shell does with a decoded request: the edited line, or null when it must do nothing. */
export const applyShellAcceptRequest = (
  request: ShellAcceptRequest,
  line: ShellLine
): ShellLine | null => {
  if (!line.before.endsWith(request.expected)) return null;

  const before =
    line.before.slice(0, line.before.length - request.expected.length) + request.replacement;

  if (!request.separator) return { before, after: line.after };

  return {
    before: `${before} `,
    after: line.after.startsWith(" ") ? line.after.slice(1) : line.after,
  };
};
