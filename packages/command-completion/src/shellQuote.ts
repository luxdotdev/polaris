import type { QuoteKind } from "./types.ts";

const DOUBLE_QUOTE_ESCAPES = new Set(['"', "\\", "$", "`", "\n"]);

const UNQUOTED_ESCAPE_RE = /[ "'\\$&|;<>()?*[\]{}#~!`^%]/g;

const SINGLE_QUOTED_ESCAPE_RE = /[\\']/g;

const DOUBLE_QUOTED_ESCAPE_RE = /[\\"$`!]/g;

const UNSAFE_CONTROL_RE = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;

export interface ScannedRawToken {
  readonly decoded: string;
  readonly charRawStart: ReadonlyArray<number>;
  readonly charRawEnd: ReadonlyArray<number>;
  readonly quoteAfterChar: ReadonlyArray<QuoteKind>;
  readonly endQuote: QuoteKind;
  readonly openingQuote: QuoteKind;
  readonly closingQuoteOffset: number | null;
}

interface ScanState {
  decoded: string;
  quote: QuoteKind;
  openingQuote: QuoteKind;
  closingQuoteOffset: number | null;
  exitedOpeningQuote: boolean;
  readonly charRawStart: Array<number>;
  readonly charRawEnd: Array<number>;
  readonly quoteAfterChar: Array<QuoteKind>;
}

const pushDecodedChar = (state: ScanState, ch: string, start: number, end: number): void => {
  state.decoded += ch;
  state.charRawStart.push(start);
  state.charRawEnd.push(end);
  state.quoteAfterChar.push(state.quote);
};

const stepDoubleQuoted = (raw: string, index: number, state: ScanState): number => {
  const ch = raw[index] ?? "";

  if (ch === '"') {
    if (state.openingQuote === '"' && !state.exitedOpeningQuote) {
      state.closingQuoteOffset = index;
      state.exitedOpeningQuote = true;
    }

    state.quote = null;

    return index + 1;
  }

  if (ch === "\\" && index + 1 < raw.length) {
    const next = raw[index + 1] ?? "";

    if (DOUBLE_QUOTE_ESCAPES.has(next)) {
      pushDecodedChar(state, next, index, index + 2);
    } else {
      pushDecodedChar(state, "\\", index, index + 1);
      pushDecodedChar(state, next, index + 1, index + 2);
    }

    return index + 2;
  }

  pushDecodedChar(state, ch, index, index + 1);

  return index + 1;
};

const stepSingleQuoted = (raw: string, index: number, state: ScanState): number => {
  const ch = raw[index] ?? "";

  if (ch === "'") {
    if (state.openingQuote === "'" && !state.exitedOpeningQuote) {
      state.closingQuoteOffset = index;
      state.exitedOpeningQuote = true;
    }

    state.quote = null;

    return index + 1;
  }

  pushDecodedChar(state, ch, index, index + 1);

  return index + 1;
};

const stepUnquoted = (raw: string, index: number, state: ScanState): number => {
  const ch = raw[index] ?? "";

  if (state.exitedOpeningQuote) {
    state.openingQuote = null;
    state.closingQuoteOffset = null;
  }

  if (ch === '"' || ch === "'") {
    if (index === 0 && !state.exitedOpeningQuote) state.openingQuote = ch;

    state.quote = ch;

    return index + 1;
  }

  if (ch === "\\") {
    if (index + 1 < raw.length) {
      pushDecodedChar(state, raw[index + 1] ?? "", index, index + 2);

      return index + 2;
    }

    return index + 1;
  }

  pushDecodedChar(state, ch, index, index + 1);

  return index + 1;
};

/**
 * Walk a raw shell token slice, tracking decoded-to-raw character offsets
 * and quote transitions using the same quoting rules as the tokenizer.
 */
export const scanRawToken = (raw: string, initialQuote: QuoteKind = null): ScannedRawToken => {
  const state: ScanState = {
    decoded: "",
    quote: initialQuote,
    openingQuote: initialQuote,
    closingQuoteOffset: null,
    exitedOpeningQuote: false,
    charRawStart: [],
    charRawEnd: [],
    quoteAfterChar: [],
  };

  let i = 0;

  while (i < raw.length) {
    if (state.quote === "'") {
      i = stepSingleQuoted(raw, i, state);
    } else if (state.quote === '"') {
      i = stepDoubleQuoted(raw, i, state);
    } else {
      i = stepUnquoted(raw, i, state);
    }
  }

  return {
    decoded: state.decoded,
    charRawStart: state.charRawStart,
    charRawEnd: state.charRawEnd,
    quoteAfterChar: state.quoteAfterChar,
    endQuote: state.quote,
    openingQuote: state.openingQuote,
    closingQuoteOffset: state.closingQuoteOffset,
  };
};

/** Find the index of the matching closing quote inside a raw slice that starts inside `quote`. */
const findClosingQuoteOffset = (raw: string, quote: "'" | '"'): number | null => {
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i] ?? "";

    if (ch === quote) return i;

    if (quote === '"' && ch === "\\" && i + 1 < raw.length) {
      i += 2;
      continue;
    }

    i += 1;
  }

  return null;
};

export interface RawSliceInput {
  readonly rawPrefix: string;
  readonly rawSuffix?: string;
  readonly tokenStart: number;
  readonly tokenEnd: number;
  readonly decodedPrefixLength: number;
  readonly initialQuote?: QuoteKind;
  readonly preserveQuotes?: boolean;
}

export interface ResolvedRawSlice {
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly activeQuote: QuoteKind;
}

const computeQuotedReplaceEnd = (
  rawTailInPrefix: string,
  rawSuffix: string | undefined,
  tailStartOffset: number,
  cursorOffset: number,
  tokenEnd: number,
  quote: "'" | '"'
): number => {
  const closeInPrefix = findClosingQuoteOffset(rawTailInPrefix, quote);

  if (closeInPrefix !== null) return tailStartOffset + closeInPrefix;

  if (rawSuffix !== undefined && rawSuffix.length > 0) {
    const closeInSuffix = findClosingQuoteOffset(rawSuffix, quote);

    if (closeInSuffix !== null) return cursorOffset + closeInSuffix;
  }

  return tokenEnd;
};

/**
 * Compute raw replacement offsets and active quoting context for a decoded prefix slice
 * (such as the segment after `/` in a path or after `:` in a `getQueryTerm` token).
 */
export const resolveRawPrefixSlice = (input: RawSliceInput): ResolvedRawSlice => {
  const initialQuote = input.initialQuote ?? null;
  const scanned = scanRawToken(input.rawPrefix, initialQuote);
  const cursorOffset = input.tokenStart + input.rawPrefix.length;

  if (input.decodedPrefixLength > 0) {
    const lastPrefixIdx = input.decodedPrefixLength - 1;
    const rawOffset = scanned.charRawEnd[lastPrefixIdx] ?? input.rawPrefix.length;
    const activeQuote = scanned.quoteAfterChar[lastPrefixIdx] ?? scanned.endQuote;
    const replaceStart = input.tokenStart + rawOffset;

    if (activeQuote !== null) {
      const replaceEnd = computeQuotedReplaceEnd(
        input.rawPrefix.slice(rawOffset),
        input.rawSuffix,
        replaceStart,
        cursorOffset,
        input.tokenEnd,
        activeQuote
      );

      return { replaceStart, replaceEnd, activeQuote };
    }

    return { replaceStart, replaceEnd: input.tokenEnd, activeQuote: null };
  }

  if (input.preserveQuotes && scanned.openingQuote !== null) {
    const leadOffset = initialQuote === null ? 1 : 0;
    const replaceStart = input.tokenStart + leadOffset;

    if (scanned.closingQuoteOffset !== null) {
      return {
        replaceStart,
        replaceEnd: input.tokenStart + scanned.closingQuoteOffset,
        activeQuote: scanned.openingQuote,
      };
    }

    const replaceEnd = computeQuotedReplaceEnd(
      "",
      input.rawSuffix,
      replaceStart,
      cursorOffset,
      input.tokenEnd,
      scanned.openingQuote
    );

    return { replaceStart, replaceEnd, activeQuote: scanned.openingQuote };
  }

  return {
    replaceStart: input.tokenStart,
    replaceEnd: input.tokenEnd,
    activeQuote: initialQuote,
  };
};

/** True when a value holds C0/DEL/C1 controls, lone surrogates, or Unicode line/paragraph separators. */
export const hasUnsafeControlChar = (value: string): boolean => UNSAFE_CONTROL_RE.test(value);

/**
 * True when a formatted insert value reads back the same inside `` `...` ``, where the shell
 * first drops the backslash before `` ` ``, `$` and `\\`, turning an escaped one live.
 */
export const isSafeInBackticks = (insertValue: string): boolean => !/[`$]|\\\\/.test(insertValue);

/**
 * Quote or escape a generator-derived value (path, branch, script, etc.) to match
 * the active shell quoting context so zsh, bash and fish all read it back literally.
 * Returns `null` when the value contains control characters or line separators.
 */
export const formatShellInsertValue = (value: string, quote: QuoteKind): string | null => {
  if (UNSAFE_CONTROL_RE.test(value)) return null;

  if (quote === "'") {
    // Exit single quotes for `'` and `\` so the result parses identically in zsh, bash and fish.
    return value.replace(SINGLE_QUOTED_ESCAPE_RE, (ch) => (ch === "'" ? "'\\''" : "'\\\\'"));
  }

  if (quote === '"') {
    return value.replace(DOUBLE_QUOTED_ESCAPE_RE, (ch) => {
      if (ch === "`") return '"\\`"';

      if (ch === "!") return "\"'!'\"";

      return `\\${ch}`;
    });
  }

  const escaped = value.replace(UNQUOTED_ESCAPE_RE, "\\$&");

  return escaped.startsWith("=") ? `\\${escaped}` : escaped;
};
