import type { EnvAssignment, QuoteKind, Token, TokenizedCommand } from "./types.ts";

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const isWhitespace = (ch: string): boolean => ch === " " || ch === "\t" || ch === "\r";

const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9";

const fdRedirectionLength = (text: string, pos: number, operatorPos: number): number => {
  const ch = text[operatorPos] ?? "";
  const next = text[operatorPos + 1] ?? "";
  const after = text[operatorPos + 2] ?? "";

  if (ch === "<" && next === "<" && after === "<") return operatorPos - pos + 3;

  if (next === ch) return operatorPos - pos + 2;

  if (next === "&") {
    let end = operatorPos + 2;

    while (end < text.length && (isDigit(text[end] ?? "") || text[end] === "-")) end += 1;

    return end - pos;
  }

  return operatorPos - pos + 1;
};

/** Returns the length of a shell redirection operator at `pos`, or 0. */
const redirectionLength = (text: string, pos: number): number => {
  let i = pos;

  while (i < text.length && isDigit(text[i] ?? "")) i += 1;

  const ch = text[i] ?? "";

  if (ch === ">" || ch === "<") return fdRedirectionLength(text, pos, i);

  if (i === pos && ch === "&" && text[i + 1] === ">") {
    return text[i + 2] === ">" ? 3 : 2;
  }

  return 0;
};

/** Returns the length of a command separator at `pos`, or 0. */
const separatorLength = (text: string, pos: number): number => {
  const ch = text[pos] ?? "";
  const next = text[pos + 1] ?? "";

  if (ch === ";" || ch === "\n" || ch === "(" || ch === "`") return 1;

  if (ch === "$" && next === "(") return 2;

  if (ch === "&" && next === "&") return 2;

  if (ch === "|" && (next === "|" || next === "&")) return 2;

  if (ch === "|" || ch === "&") return 1;

  return 0;
};

interface ReadSingleResult {
  readonly value: string;
  readonly pos: number;
  readonly open: boolean;
}

const readSingleQuoted = (text: string, start: number): ReadSingleResult => {
  let value = "";
  let i = start + 1;

  while (i < text.length) {
    const ch = text[i] ?? "";

    if (ch === "'") return { value, pos: i + 1, open: false };

    value += ch;
    i += 1;
  }

  return { value, pos: i, open: true };
};

const DOUBLE_QUOTE_ESCAPES = new Set(['"', "\\", "$", "`", "\n"]);

const readDoubleQuoted = (text: string, start: number): ReadSingleResult => {
  let value = "";
  let i = start + 1;

  while (i < text.length) {
    const ch = text[i] ?? "";

    if (ch === '"') return { value, pos: i + 1, open: false };

    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1] ?? "";
      value += DOUBLE_QUOTE_ESCAPES.has(next) ? next : `\\${next}`;
      i += 2;
      continue;
    }

    value += ch;
    i += 1;
  }

  return { value, pos: i, open: true };
};

const isTokenBoundary = (text: string, pos: number): boolean => {
  const ch = text[pos] ?? "";

  if (isWhitespace(ch)) return true;

  if (redirectionLength(text, pos) > 0) return true;

  return separatorLength(text, pos) > 0;
};

interface ReadTokenResult {
  readonly token: Token;
  readonly nextPos: number;
}

interface TokenPiece {
  readonly text: string;
  readonly nextPos: number;
  readonly openQuote: QuoteKind;
  readonly quoted: boolean;
}

const readTokenPiece = (text: string, pos: number): TokenPiece => {
  const ch = text[pos] ?? "";

  if (ch === "'") {
    const inner = readSingleQuoted(text, pos);

    return {
      text: inner.value,
      nextPos: inner.pos,
      openQuote: inner.open ? "'" : null,
      quoted: true,
    };
  }

  if (ch === '"') {
    const inner = readDoubleQuoted(text, pos);

    return {
      text: inner.value,
      nextPos: inner.pos,
      openQuote: inner.open ? '"' : null,
      quoted: true,
    };
  }

  if (ch === "\\") {
    const escaped = pos + 1 < text.length ? (text[pos + 1] ?? "") : "";
    const nextPos = pos + 1 < text.length ? pos + 2 : pos + 1;

    return { text: escaped, nextPos, openQuote: null, quoted: true };
  }

  return { text: ch, nextPos: pos + 1, openQuote: null, quoted: false };
};

interface MutableToken {
  value: string;
  raw: string;
  start: number;
  end: number;
  quote: QuoteKind;
  hasQuotedEquals?: boolean;
}

const readToken = (text: string, start: number): ReadTokenResult => {
  let i = start;
  let value = "";
  let openQuote: QuoteKind = null;
  let hasQuotedEquals = false;
  let sawEquals = false;

  while (i < text.length && !isTokenBoundary(text, i)) {
    const piece = readTokenPiece(text, i);

    if (piece.quoted && !sawEquals) hasQuotedEquals = true;

    if (!piece.quoted && piece.text === "=") sawEquals = true;

    if (piece.openQuote !== null) openQuote = piece.openQuote;

    value += piece.text;
    i = piece.nextPos;
  }

  const token: MutableToken = {
    value,
    raw: text.slice(start, i),
    start,
    end: i,
    quote: openQuote,
  };

  if (hasQuotedEquals) token.hasQuotedEquals = true;

  return { token, nextPos: i };
};

interface ScanResult {
  readonly tokens: Array<Token>;
  readonly segmentStart: number;
  readonly endedOnBoundary: boolean;
}

const scanActiveSegment = (slice: string): ScanResult => {
  const tokens: Array<Token> = [];
  let segmentStart = 0;
  let i = 0;
  let endedOnBoundary = true;

  while (i < slice.length) {
    if (isWhitespace(slice[i] ?? "")) {
      endedOnBoundary = true;
      i += 1;
      continue;
    }

    const redirLen = redirectionLength(slice, i);

    if (redirLen > 0) {
      endedOnBoundary = true;
      i += redirLen;
      continue;
    }

    const sepLen = separatorLength(slice, i);

    if (sepLen > 0) {
      tokens.length = 0;
      i += sepLen;
      segmentStart = i;
      endedOnBoundary = true;
      continue;
    }

    const read = readToken(slice, i);
    tokens.push(read.token);
    i = read.nextPos;
    endedOnBoundary = false;
  }

  return { tokens, segmentStart, endedOnBoundary };
};

const parseEnvAssignment = (token: Token): EnvAssignment | null => {
  if (token.hasQuotedEquals) return null;

  const eq = token.value.indexOf("=");

  if (eq <= 0) return null;

  const name = token.value.slice(0, eq);

  if (!ENV_NAME_RE.test(name)) return null;

  return {
    name,
    value: token.value.slice(eq + 1),
    raw: token.raw,
    start: token.start,
    end: token.end,
  };
};

const commandBasename = (rawCommand: string): string => {
  const slash = rawCommand.lastIndexOf("/");

  return slash >= 0 ? rawCommand.slice(slash + 1) : rawCommand;
};

/**
 * Tokenize a shell command line up to `cursor`, returning the active command
 * after the latest `;`, `|`, `||`, `&&`, `&` or newline separator, any leading
 * environment assignments, the parsed tokens, and the token under the cursor.
 */
export const tokenize = (line: string, cursor: number = line.length): TokenizedCommand => {
  const clamped = Math.max(0, Math.min(cursor, line.length));
  const slice = line.slice(0, clamped);
  const { tokens: rawTokens, segmentStart, endedOnBoundary } = scanActiveSegment(slice);

  const allTokens: Array<Token> = [...rawTokens];

  if (endedOnBoundary || allTokens.length === 0) {
    allTokens.push({
      value: "",
      raw: "",
      start: clamped,
      end: clamped,
      quote: null,
    });
  }

  const envAssignments: Array<EnvAssignment> = [];
  let commandOffset = 0;

  while (commandOffset < allTokens.length - 1) {
    const candidate = allTokens[commandOffset];

    if (candidate === undefined) break;

    const assignment = parseEnvAssignment(candidate);

    if (assignment === null) break;

    envAssignments.push(assignment);
    commandOffset += 1;
  }

  const commandTokens = allTokens.slice(commandOffset);
  const currentTokenIndex = commandTokens.length - 1;

  const currentToken = commandTokens[currentTokenIndex] ?? {
    value: "",
    raw: "",
    start: clamped,
    end: clamped,
    quote: null,
  };

  const firstValue = commandTokens[0]?.value ?? "";

  const firstIsPartialEnv =
    commandTokens.length === 1 && parseEnvAssignment(commandTokens[0]!) !== null;

  const command = firstValue.length > 0 && !firstIsPartialEnv ? commandBasename(firstValue) : null;

  return {
    command,
    tokens: commandTokens.map((tok) => tok.value),
    tokenDetails: commandTokens,
    currentTokenIndex,
    currentToken,
    envAssignments,
    segmentStart,
    atCommandPosition: currentTokenIndex === 0,
  };
};
