/** Secret redaction shared by the Daemon's receiver and every Self-Trace recorder (ENG-754). */
const marker = "[redacted]";

/** Match semantic-convention prefixes and camelCase as well as header names. */
export const sensitive = (key: string): boolean =>
  /auth|cookie|token|api[-_. ]?key|password|passwd|secret|credential|private[-_. ]?key|signature|jwt|session|passphrase|pwd/i.test(
    key
  );

const querySecret = (key: string) => sensitive(key) || /^(sig|code|key|x-amz-.*)$/i.test(key);

const urlPattern = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi;

const scrubUrl = (url: string): string =>
  url.replace(/^(\w[\w+.-]*:\/\/)[^/?#]*@/, `$1${marker}@`).replace(/[?&][^&#]*/g, (pair) => {
    const equal = pair.indexOf("=");

    if (equal < 2) return pair;

    const key = pair.slice(1, equal);
    let decoded = key;

    try {
      decoded = decodeURIComponent(key.replace(/\+/g, " "));
    } catch {
      /* Keep malformed keys literal. */
    }

    return querySecret(decoded) ? `${pair.slice(0, equal + 1)}${marker}` : pair;
  });

/** Preserve URL spelling, paths and stack-frame locations; only credentials are replaced. */
export const redactUrls = (text: string): string =>
  text.includes("://") ? text.replace(urlPattern, scrubUrl) : text;

const vendorToken =
  /\b(?:sk-[\w-]+|gh[pousr]_[\w]+|xox[a-z]-[\w-]+|AKIA[A-Z0-9]{16}|(?<!-)eyJ[\w-]*\.[\w-]+\.[\w-]+)\b/;

const flag = /(?<![\w.-])(?:--[\w.-]+|-u)(?==|[^\S\r\n])/;

const key = /(?<![\w.-])(?<label>[\w.-]+)["']?[^\S\r\n]*[:=]/;

const sql = /\b(?:PASSWORD|IDENTIFIED[^\S\r\n]+BY)(?=[^\S\r\n])/;

const bearer = /\b(?:Bearer|Basic)(?=[^\S\r\n]+[A-Za-z0-9+/_=.-])/i;

const tokenPattern = new RegExp(
  [
    `(?<url>${urlPattern.source})`,
    `(?<flag>${flag.source})`,
    key.source,
    `(?<sql>${sql.source})`,
    `(?<bearer>${bearer.source})`,
    `(?<vendor>${vendorToken.source})`,
  ].join("|"),
  "gi"
);

const spaces = /[^\S\r\n]*/y;

const bearerValue = /(?:Bearer|Basic)[^\S\r\n]+(?=[A-Za-z0-9+/_=.-])/iy;

const lineBreak = /[\r\n]/g;

// Punctuation belongs to the value unless it introduces another field.
const unquotedStop = /\s|[,;&](?=[^\S\r\n]*["']?[\w.-]+["']?[^\S\r\n]*[:=])/g;

const singleQuoteStop = /['\\\r\n]/g;

const doubleQuoteStop = /["\\\r\n]/g;

const httpScheme = /[!#$%&'*+.^_`|~\w-]+[^\S\r\n]+(?=\S)/y;

const frameSuffix = /[^\S\r\n]*(?=[\r\n]|$)/y;

const endOf = (pattern: RegExp, text: string, start: number): number => {
  pattern.lastIndex = start;

  return pattern.test(text) ? pattern.lastIndex : start;
};

const nextIndex = (pattern: RegExp, text: string, start: number): number => {
  pattern.lastIndex = start;

  return pattern.exec(text)?.index ?? text.length;
};

const isQuote = (char: string | undefined): boolean => char === '"' || char === "'";

const quotedEnd = (text: string, start: number, isSql = false): number => {
  const quote = text[start];
  const stop = quote === "'" ? singleQuoteStop : doubleQuoteStop;
  let offset = start + 1;

  while (offset < text.length) {
    const at = nextIndex(stop, text, offset);
    const char = text[at];

    if (char === quote && !(isSql && text[at + 1] === quote)) return at + 1;

    if (char !== quote && char !== "\\") break;

    if (char === "\\" && (text[at + 1] === "\r" || text[at + 1] === "\n")) break;
    offset = at + 2;
  }

  return start;
};

const valueEnd = (text: string, start: number, isSql: boolean): number => {
  if (!isQuote(text[start])) return nextIndex(unquotedStop, text, start);

  const end = quotedEnd(text, start, isSql);

  return end === start ? nextIndex(lineBreak, text, start) : end;
};

const stackLocation = (text: string, offset: number, label: string, start: number, end: number) => {
  if (start !== offset + label.length + 1 || text[start - 1] !== ":") return false;

  if (!/\.[cm]?[jt]sx?$/.test(label) || !/^\d+:\d+\)?$/.test(text.slice(start, end))) return false;

  frameSuffix.lastIndex = end;

  if (!frameSuffix.test(text)) return false;

  const lineStart = offset === 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;

  return /^[^\S\r\n]*at[^\S\r\n]+\S/.test(text.slice(lineStart, end));
};

type Range = { readonly start: number; readonly end: number };

const credential = (text: string, start: number, end: number): Range | undefined =>
  start < end && !text.startsWith(marker, start) ? { start, end } : undefined;

const userCredential = (text: string, start: number, tokens: RegExp): Range | undefined => {
  if (!isQuote(text[start])) {
    const end = valueEnd(text, start, false);
    const colon = text.slice(start, end).indexOf(":");

    return colon < 0 ? undefined : credential(text, start + colon + 1, end);
  }

  const close = quotedEnd(text, start);

  if (close === start) return credential(text, start, nextIndex(lineBreak, text, start));

  tokens.lastIndex = close;
  const colon = text.slice(start, close - 1).indexOf(":");

  return colon < 0 ? undefined : credential(text, start + colon + 1, close - 1);
};

const headerCredential = (text: string, start: number): Range | undefined => {
  const quotedValue = isQuote(text[start]);
  const value = start + Number(quotedValue);
  const afterScheme = endOf(httpScheme, text, value);

  if ((!quotedValue || afterScheme !== value) && text.startsWith(marker, afterScheme)) return;

  const close = quotedValue ? quotedEnd(text, start) : start;
  const end = close === start ? nextIndex(lineBreak, text, afterScheme) : close - 1;

  if (afterScheme === value || afterScheme >= end) {
    return credential(text, start, close === start ? end : close);
  }

  return credential(text, afterScheme, end);
};

const flagCredential = (text: string, name: string, tokens: RegExp): Range | undefined => {
  const user = /^(-u|--user)$/i.test(name);

  if (!(user || sensitive(name))) return;

  const offset = tokens.lastIndex;
  const start = endOf(spaces, text, offset + Number(text[offset] === "="));

  if (text.startsWith(marker, start)) return;

  if (user) return userCredential(text, start, tokens);

  const end = valueEnd(text, endOf(bearerValue, text, start), false);

  return credential(text, start, end);
};

const pairCredential = (
  text: string,
  label: string,
  before: number,
  offset: number
): Range | undefined => {
  const keyRange = vendorToken.test(label)
    ? { start: before, end: before + label.length }
    : undefined;

  if (!sensitive(label)) return keyRange;

  const start = endOf(spaces, text, offset);

  if (text.startsWith(marker, start)) return keyRange;

  if (text[offset - 1] === ":" && /^(?:proxy-)?authorization$/i.test(label)) {
    return headerCredential(text, start);
  }

  const end = valueEnd(text, endOf(bearerValue, text, start), false);

  if (stackLocation(text, before, label, start, end)) return keyRange;

  return credential(text, keyRange?.start ?? start, end) ?? keyRange;
};

const secretRange = (text: string, match: RegExpExecArray, tokens: RegExp): Range | undefined => {
  const groups = match.groups;
  const offset = tokens.lastIndex;

  if (groups?.flag !== undefined) return flagCredential(text, groups.flag, tokens);

  if (groups?.label !== undefined) return pairCredential(text, groups.label, match.index, offset);

  if (groups?.vendor !== undefined && vendorToken.test(match[0]))
    return { start: match.index, end: offset };

  const start = endOf(spaces, text, offset);

  if (groups?.bearer !== undefined)
    return credential(text, match.index, valueEnd(text, start, false));

  if (groups?.sql !== undefined && !text.startsWith(marker, start)) {
    return credential(text, start, valueEnd(text, start, true));
  }
};

const scrub = (text: string, includeUrls: boolean): string => {
  const tokens = tokenPattern;
  tokens.lastIndex = 0;
  let match = tokens.exec(text);

  if (match === null) return text;

  const chunks: string[] = [];
  let copied = 0;

  for (; match; match = tokens.exec(text)) {
    const url = match.groups?.url;

    if (url !== undefined) {
      if (!includeUrls) continue;
      const safeUrl = scrubUrl(url);

      if (url === safeUrl) continue;
      chunks.push(text.slice(copied, match.index), safeUrl);
      copied = tokens.lastIndex;
      continue;
    }

    const range = secretRange(text, match, tokens);

    if (range === undefined) continue;

    chunks.push(text.slice(copied, range.start), marker);
    copied = range.end;
    tokens.lastIndex = Math.max(tokens.lastIndex, copied);
  }

  return copied === 0 ? text : chunks.join("") + text.slice(copied);
};

export const redactOutsideUrls = (text: string): string => scrub(text, false);

export const redactText = (text: string): string => scrub(text, true);
