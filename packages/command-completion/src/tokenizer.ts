import { substitutionAt } from "./shellContext.ts";
import type { EnvAssignment, QuoteKind, Token, TokenizedCommand } from "./types.ts";

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const isWhitespace = (ch: string): boolean => ch === " " || ch === "\t" || ch === "\r";

const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9";

interface RedirectionMatch {
  readonly length: number;
  readonly takesOperand: boolean;
}

const matchFdRedirection = (text: string, pos: number, operatorPos: number): RedirectionMatch => {
  const ch = text[operatorPos] ?? "";
  const next = text[operatorPos + 1] ?? "";
  const after = text[operatorPos + 2] ?? "";

  if (ch === "<" && next === "<" && (after === "<" || after === "-")) {
    return { length: operatorPos - pos + 3, takesOperand: true };
  }

  if (next === ch || (ch === ">" && next === "|") || (ch === "<" && next === ">")) {
    return { length: operatorPos - pos + 2, takesOperand: true };
  }

  if (next === "&") {
    let end = operatorPos + 2;

    while (end < text.length && (isDigit(text[end] ?? "") || text[end] === "-")) end += 1;

    return { length: end - pos, takesOperand: end === operatorPos + 2 };
  }

  return { length: operatorPos - pos + 1, takesOperand: true };
};

/** Matches a shell redirection operator at `pos`, or returns `null`. */
const matchRedirection = (
  text: string,
  pos: number,
  allowFdPrefix: boolean
): RedirectionMatch | null => {
  let i = pos;

  if (allowFdPrefix) {
    while (i < text.length && isDigit(text[i] ?? "")) i += 1;
  }

  const ch = text[i] ?? "";

  if (ch === ">" || ch === "<") return matchFdRedirection(text, pos, i);

  if (i === pos && ch === "&" && text[i + 1] === ">") {
    return { length: text[i + 2] === ">" ? 3 : 2, takesOperand: true };
  }

  return null;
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
  readonly trailingEscape: boolean;
}

const readSingleQuoted = (text: string, start: number): ReadSingleResult => {
  let value = "";
  let i = start + 1;

  while (i < text.length) {
    const ch = text[i] ?? "";

    if (ch === "'") return { value, pos: i + 1, open: false, trailingEscape: false };

    value += ch;
    i += 1;
  }

  return { value, pos: i, open: true, trailingEscape: false };
};

const DOUBLE_QUOTE_ESCAPES = new Set(['"', "\\", "$", "`", "\n"]);

const readDoubleQuoted = (text: string, start: number): ReadSingleResult => {
  let value = "";
  let i = start + 1;

  while (i < text.length) {
    const ch = text[i] ?? "";

    if (ch === '"') return { value, pos: i + 1, open: false, trailingEscape: false };

    if (ch === "\\") {
      if (i + 1 < text.length) {
        const next = text[i + 1] ?? "";
        value += DOUBLE_QUOTE_ESCAPES.has(next) ? next : `\\${next}`;
        i += 2;
        continue;
      }

      return { value, pos: i + 1, open: true, trailingEscape: true };
    }

    value += ch;
    i += 1;
  }

  return { value, pos: i, open: true, trailingEscape: false };
};

const ANSI_C_ESCAPES = new Set(["'", '"', "\\"]);

/** Reads `$'...'`, where a backslash escapes a quote. Other escapes keep their raw text. */
const readAnsiQuoted = (text: string, start: number): ReadSingleResult => {
  let value = "";
  let i = start + 2;

  while (i < text.length) {
    const ch = text[i] ?? "";

    if (ch === "'") return { value, pos: i + 1, open: false, trailingEscape: false };

    if (ch === "\\") {
      if (i + 1 >= text.length) return { value, pos: i + 1, open: true, trailingEscape: true };
      const next = text[i + 1] ?? "";
      value += ANSI_C_ESCAPES.has(next) ? next : `\\${next}`;
      i += 2;
      continue;
    }

    value += ch;
    i += 1;
  }

  return { value, pos: i, open: true, trailingEscape: false };
};

const isTokenBoundary = (text: string, pos: number): boolean => {
  const ch = text[pos] ?? "";

  if (isWhitespace(ch)) return true;

  if (matchRedirection(text, pos, false) !== null) return true;

  return separatorLength(text, pos) > 0;
};

interface ReadTokenResult {
  readonly token: Token;
  readonly nextPos: number;
  readonly trailingEscape: boolean;
}

interface TokenPiece {
  readonly text: string;
  readonly nextPos: number;
  readonly openQuote: QuoteKind;
  readonly quoted: boolean;
  readonly trailingEscape: boolean;
}

const quotedPiece = (inner: ReadSingleResult, quote: "'" | '"'): TokenPiece => ({
  text: inner.value,
  nextPos: inner.pos,
  openQuote: inner.open ? quote : null,
  quoted: true,
  trailingEscape: inner.trailingEscape,
});

const readTokenPiece = (text: string, pos: number): TokenPiece => {
  const ch = text[pos] ?? "";
  const pair = text.slice(pos, pos + 2);

  if (ch === "'") return quotedPiece(readSingleQuoted(text, pos), "'");

  if (ch === '"') return quotedPiece(readDoubleQuoted(text, pos), '"');

  if (pair === "$'") return quotedPiece(readAnsiQuoted(text, pos), "'");

  if (ch === "\\") {
    return {
      text: pair.slice(1),
      nextPos: pos + pair.length,
      openQuote: null,
      quoted: true,
      trailingEscape: pair.length === 1,
    };
  }

  // `$$` is one parameter, so a quote after it is an ordinary one.
  const plain = pair === "$$" ? pair : ch;

  return {
    text: plain,
    nextPos: pos + plain.length,
    openQuote: null,
    quoted: false,
    trailingEscape: false,
  };
};

interface MutableToken {
  value: string;
  raw: string;
  start: number;
  end: number;
  quote: QuoteKind;
  hasQuotedEquals?: boolean;
  rawSuffix?: string;
}

const readToken = (text: string, start: number): ReadTokenResult => {
  let i = start;
  let value = "";
  let openQuote: QuoteKind = null;
  let hasQuotedEquals = false;
  let sawEquals = false;
  let trailingEscape = false;

  while (i < text.length && !isTokenBoundary(text, i)) {
    const piece = readTokenPiece(text, i);

    if (piece.quoted && !sawEquals) hasQuotedEquals = true;

    if (!piece.quoted && piece.text === "=") sawEquals = true;

    if (piece.openQuote !== null) openQuote = piece.openQuote;

    trailingEscape = piece.trailingEscape;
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

  return { token, nextPos: i, trailingEscape };
};

const extendTokenEnd = (
  line: string,
  cursor: number,
  openQuote: QuoteKind,
  trailingEscape: boolean
): number => {
  let i = cursor;

  if (trailingEscape && i < line.length) i += 1;

  if (openQuote === "'") {
    const inner = readSingleQuoted(line, i - 1);
    i = inner.pos;

    if (inner.open) return i;
  } else if (openQuote === '"') {
    const inner = readDoubleQuoted(line, i - 1);
    i = inner.pos;

    if (inner.open) return i;
  }

  while (i < line.length && !isTokenBoundary(line, i)) {
    const piece = readTokenPiece(line, i);
    i = piece.nextPos;
  }

  return i;
};

interface ScanResult {
  readonly tokens: Array<Token>;
  readonly segmentStart: number;
  readonly endedOnBoundary: boolean;
  readonly atRedirectOperand: boolean;
  readonly trailingEscape: boolean;
}

const scanActiveSegment = (slice: string): ScanResult => {
  const tokens: Array<Token> = [];
  let segmentStart = 0;
  let i = 0;
  let endedOnBoundary = true;
  let pendingRedirect = false;
  let lastTokenWasRedirect = false;
  let trailingEscape = false;

  while (i < slice.length) {
    if (isWhitespace(slice[i] ?? "")) {
      endedOnBoundary = true;
      lastTokenWasRedirect = false;
      trailingEscape = false;
      i += 1;
      continue;
    }

    const redir = matchRedirection(slice, i, true);

    if (redir !== null) {
      endedOnBoundary = true;
      lastTokenWasRedirect = false;
      trailingEscape = false;
      pendingRedirect = redir.takesOperand;
      i += redir.length;
      continue;
    }

    const sepLen = separatorLength(slice, i);

    if (sepLen > 0) {
      tokens.length = 0;
      i += sepLen;
      segmentStart = i;
      endedOnBoundary = true;
      pendingRedirect = false;
      lastTokenWasRedirect = false;
      trailingEscape = false;
      continue;
    }

    const read = readToken(slice, i);
    i = read.nextPos;
    endedOnBoundary = false;
    trailingEscape = read.trailingEscape;

    if (pendingRedirect) {
      pendingRedirect = false;
      lastTokenWasRedirect = true;
      continue;
    }

    lastTokenWasRedirect = false;
    tokens.push(read.token);
  }

  return {
    tokens,
    segmentStart,
    endedOnBoundary,
    atRedirectOperand: pendingRedirect || lastTokenWasRedirect,
    trailingEscape,
  };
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

const attachTokenSuffix = (
  token: Token,
  line: string,
  cursor: number,
  trailingEscape: boolean
): Token => {
  const fullEnd = extendTokenEnd(line, cursor, token.quote, trailingEscape);

  if (fullEnd <= cursor) return token;

  return { ...token, end: fullEnd, rawSuffix: line.slice(cursor, fullEnd) };
};

/**
 * Tokenize a shell command line up to `cursor`, returning the active command
 * after the latest `;`, `|`, `||`, `&&`, `&` or newline separator, any leading
 * environment assignments, the parsed tokens, and the token under the cursor.
 */
export const tokenize = (line: string, cursor: number = line.length): TokenizedCommand => {
  const clamped = Math.max(0, Math.min(cursor, line.length));
  const slice = line.slice(0, clamped);

  const {
    tokens: rawTokens,
    segmentStart,
    endedOnBoundary,
    atRedirectOperand,
    trailingEscape,
  } = scanActiveSegment(slice);

  const allTokens: Array<Token> = [...rawTokens];

  if (atRedirectOperand || endedOnBoundary || allTokens.length === 0) {
    const empty: Token = {
      value: "",
      raw: "",
      start: clamped,
      end: clamped,
      quote: null,
    };

    allTokens.push(atRedirectOperand ? empty : attachTokenSuffix(empty, line, clamped, false));
  } else {
    const lastIdx = allTokens.length - 1;
    const last = allTokens[lastIdx];

    if (last !== undefined) {
      allTokens[lastIdx] = attachTokenSuffix(last, line, clamped, trailingEscape);
    }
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

  const result: TokenizedCommand = {
    command,
    tokens: commandTokens.map((tok) => tok.value),
    tokenDetails: commandTokens,
    currentTokenIndex,
    currentToken,
    envAssignments,
    segmentStart,
    atCommandPosition: currentTokenIndex === 0,
    substitution: substitutionAt(slice, currentToken),
  };

  return atRedirectOperand ? { ...result, atRedirectOperand: true } : result;
};
