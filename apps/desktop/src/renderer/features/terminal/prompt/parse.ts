/** Parsing of the Shell Integration OSC payloads (ADR 0143); both come from untrusted output. */
import { SHELL_BUFFER_KIND, SHELL_PROMPT_MARKS } from "@polaris/protocol";
import { codePoints } from "./read.ts";
import type { BufferReport } from "./state.ts";

export type PromptMarkKind = "promptStart" | "inputStart" | "commandStart" | "commandEnd";

const MARKS: ReadonlyMap<string, PromptMarkKind> = new Map([
  [SHELL_PROMPT_MARKS.promptStart, "promptStart"],
  [SHELL_PROMPT_MARKS.inputStart, "inputStart"],
  [SHELL_PROMPT_MARKS.commandStart, "commandStart"],
  [SHELL_PROMPT_MARKS.commandEnd, "commandEnd"],
]);

/** The mark of an OSC 133 payload (`A`, `B`, `D;0`, `A;cl=m`…); null for marks we don't use. */
export const parsePromptMark = (data: string): PromptMarkKind | null =>
  MARKS.get(data.split(";", 1)[0] ?? "") ?? null;

/** Larger reports are dropped: no command line the popup serves is this long. */
const MAX_REPORT_CHARS = 64 * 1024;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const DIGITS = /^\d{1,9}$/;

const utf8 = new TextDecoder("utf-8", { fatal: true });

const decodeBase64 = (text: string): string | null => {
  try {
    return utf8.decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
};

/** An OSC 6973 payload, `buffer;<cursor>;<base64>`; null when malformed in any way. */
export const parseBufferReport = (data: string): BufferReport | null => {
  if (data.length > MAX_REPORT_CHARS) return null;
  const [kind, cursorField, encoded, ...rest] = data.split(";");

  if (kind !== SHELL_BUFFER_KIND || rest.length > 0 || cursorField === undefined) return null;

  if (encoded === undefined || !DIGITS.test(cursorField) || !BASE64.test(encoded)) return null;
  const text = decodeBase64(encoded);
  const cursor = Number(cursorField);

  if (text === null || cursor > codePoints(text)) return null;

  return { text, cursor };
};
