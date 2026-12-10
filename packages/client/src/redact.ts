/** Secret redaction shared by the Daemon's receiver and every Self-Trace recorder (ENG-754). */
const marker = "[redacted]";

// A key part that names a credential wherever it appears in the key.
const strongWord =
  /password|passwd|passphrase|credential|apikey|privatekey|accesskey|accountkey|cookie|jwt|secret(?:s|key)?$|authorization$|^pwd$/;

// A key part that names a credential only as the key's last part (`max_tokens` is a count).
const weakWord =
  /token$|^o?auth$|^authentication$|session$|sessid$|^(?:signature|sig|pass|pw|sid|jsessionid)$/;

const keyQualifier =
  /^(?:api|private|access|account|secret|shared|signing|encryption|master|client|storage|sas)$/;

const valueSuffix = /^(?:value|header|string|b64|base64|raw|hash)$/;

const keyParts = (key: string): string[] =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((part) => part !== "");

// `TOKEN_2` and `api_key_v2` name the same credential as `TOKEN` and `api_key`.
const withoutVersion = (parts: ReadonlyArray<string>): ReadonlyArray<string> => {
  let end = parts.length;

  while (end > 1 && /^v?\d+$/.test(parts[end - 1] ?? "")) end--;

  return parts.slice(0, end);
};

/** Match credential words on key-part boundaries: `authToken` and `API_KEY`, not `author` or `input_tokens`. */
export const sensitive = (key: string): boolean => {
  const parts = withoutVersion(keyParts(key));

  if (parts.some((part) => strongWord.test(part))) return true;
  const last = parts.length - 1;
  const head = valueSuffix.test(parts[last] ?? "") ? last - 1 : last;
  const word = parts[head] ?? "";

  return weakWord.test(word) || (word === "key" && keyQualifier.test(parts[head - 1] ?? ""));
};

const querySecret = (key: string) => sensitive(key) || /^(sig|code|key|x-amz-.*)$/i.test(key);

const vendorToken =
  /\b(?:sk-[\w-]+|[sr]k_(?:live|test)_\w+|github_pat_\w+|gh[pousr]_\w+|glpat-[\w-]+|xox[a-z]-[\w-]+|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{20,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|eyJ[\w-]{0,256}\.[\w-]+\.[\w-]+)\b/;

const urlPattern = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi;

// In free text a URL ends before a glued `;key=` or `,key=`, so the key scan sees that field.
const urlToken = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/(?:[^\s<>"';,]|[;,](?![\w.%-]+=))+/;

const urlPair = /(?:[?&#;]|,(?=[\w.%+-]+=))(?:[^&#;,]|,(?![\w.%+-]+=))*/g;

const nestedKey = /[?&#;]([^=&#;?]{1,256})=/g;

const decode = (value: string): string => {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
};

// A token-shaped value, or a nested URL carrying a credential, is secret under any key.
const secretValue = (value: string): boolean => {
  const decoded = decode(value);

  if (vendorToken.test(decoded)) return true;

  if (!decoded.includes("=")) return false;

  for (const nested of decoded.matchAll(nestedKey)) if (querySecret(nested[1] ?? "")) return true;

  return false;
};

// Drivers split userinfo on the last `@`, so a password may hold `/`, `?` or `#`.
const scrubUserinfo = (url: string): string => {
  const plain = /^(\w[\w+.-]*:\/\/)[^/?#]*@/.exec(url);

  if (plain) return `${plain[1]}${marker}@${url.slice(plain[0].length)}`;
  const user = /^(\w[\w+.-]*:\/\/)[^/?#@:]*:(?!\d*(?:[/?#]|$))/.exec(url);
  const at = url.lastIndexOf("@");

  return user === null || at < user[0].length ? url : `${user[1]}${marker}@${url.slice(at + 1)}`;
};

const scrubUrl = (url: string): string =>
  scrubUserinfo(url).replace(urlPair, (pair) => {
    const equal = pair.indexOf("=");

    if (equal < 2) return pair;
    const key = decode(pair.slice(1, equal));
    const value = pair.slice(equal + 1);
    const secret = key.split("?").some(querySecret) || secretValue(value);

    return secret && value !== marker ? `${pair.slice(0, equal + 1)}${marker}` : pair;
  });

/** Preserve URL spelling, paths and stack-frame locations; only credentials are replaced. */
export const redactUrls = (text: string): string =>
  text.includes("://") ? text.replace(urlPattern, scrubUrl) : text;

const pem = /-----BEGIN[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;

// `//user:pass@host` and scheme-less `user:pass@host:port`; the password is bounded.
const userinfo =
  /(?<![\w.:/@-])(?:\/\/[^\s/?#@:]{0,256}:|[\w.-]{1,256}:(?=[^\s@/?#:]{1,256}@[\w.-]+:\d))/;

const flag = /(?<![\w.-])(?:--[\w.-]+(?==|[^\S\r\n])|-[upU](?![\w.-]*=))/;

const xml = /<(?<xml>[\w.-]{1,64})>/;

const key =
  /(?<![\w.-])(?<!\\(?=u[0-9a-fA-F]{4}))(?<label>(?:[\w.-]|\\u[0-9a-fA-F]{4})+)(?:\\*["']|\])?[^\S\r\n]*(?<sep>[:=])/;

const sql = /\b(?:PASSWORD|IDENTIFIED[^\S\r\n]+BY)(?=[^\S\r\n])/;

const bearer = /\b(?:Bearer|Basic)(?=[^\S\r\n]+[A-Za-z0-9+/_=.~-])/i;

const tokenPattern = new RegExp(
  [
    `(?<pem>${pem.source})`,
    `(?<url>${urlToken.source})`,
    `(?<userinfo>${userinfo.source})`,
    `(?<flag>${flag.source})`,
    xml.source,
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

const lineOrSingle = /[\r\n']/g;

const lineOrDouble = /[\r\n"]/g;

const lineOrOpener = (opener: string | undefined): RegExp => {
  if (opener === "'") return lineOrSingle;

  return opener === '"' ? lineOrDouble : lineBreak;
};

// Punctuation belongs to the value unless it introduces another field.
const fieldAhead = String.raw`(?=[^\S\r\n]*(?:\\*["'])?[\w.-]+(?:\\*["'])?[^\S\r\n]*[:=])`;

const unquotedStop = new RegExp(String.raw`\s|[,;&]${fieldAhead}`, "g");

// A `key: value` runs to the end of the line unless another field or a structure follows.
const colonStop = new RegExp(String.raw`[\r\n]|[\s,;&]${fieldAhead}|\s(?=[{[("'])`, "g");

const sqlStop = /[\s;]/g;

const httpScheme = /[!#$%&'*+.^_`|~\w-]+[^\S\r\n]+(?=\S)/y;

const settled = /(?:[^\S\r\n]|[)\]}>"'`;,.:!?\\])*/y;

const escapedQuote = /\\+["']/y;

const blockIndicator = /[|>][+-]?[1-9]?[+-]?[^\S\r\n]*(?=[\r\n]|$)/y;

const sqlAssign = /(?:FOR[^\S\r\n]+[^\s=]{1,256}[^\S\r\n]*)?=[^\S\r\n]*/iy;

const bearerToken = /[A-Za-z0-9+/_.~-]+=*/y;

const endOf = (pattern: RegExp, text: string, start: number): number => {
  pattern.lastIndex = start;

  return pattern.test(text) ? pattern.lastIndex : start;
};

const nextIndex = (pattern: RegExp, text: string, start: number): number => {
  pattern.lastIndex = start;

  return pattern.exec(text)?.index ?? text.length;
};

const isQuote = (char: string | undefined): boolean => char === '"' || char === "'";

const isBreak = (char: string | undefined): boolean => char === "\r" || char === "\n";

type Range = { readonly start: number; readonly end: number };

type Stop = "assign" | "colon" | "sql";

// What a quoted value glues on as one shell word; the marker followed by it is still live.
const gluedTail = /[\w'"\\]/;

// The marker ends a value at closing punctuation; `[redacted]tail` and `[redacted] x` are live.
const credential = (text: string, start: number, end: number): Range | undefined => {
  if (start >= end) return;
  const after = start + marker.length;

  if (!text.startsWith(marker, start)) return { start, end };

  if (endOf(settled, text, after) >= end) return;

  if (!gluedTail.test(text[after] ?? "") && !/\s/.test(text[after] ?? "")) return;

  return { start, end };
};

const pemEnd = (text: string, from: number): number => {
  const end = text.indexOf("-----END", from);

  if (end < 0) return text.length;
  const close = text.indexOf("-----", end + 8);

  return close < 0 ? text.length : close + 5;
};

const quotedEnd = (text: string, start: number, isSql = false): number => {
  const quote = text[start];
  let offset = start + 1;

  for (; offset < text.length && !isBreak(text[offset]); offset++) {
    const char = text[offset];

    if (char === "\\") offset++;
    else if (char === quote && isSql && text[offset + 1] === quote) offset++;
    else if (char === quote) return offset + 1;
  }

  return start;
};

// `\"secret\"` closes at the same escape depth it opened with.
const escapedEnd = (text: string, start: number): number => {
  const open = endOf(escapedQuote, text, start);
  const closing = text.slice(start, open);

  for (let at = text.indexOf(closing, open); at >= 0; at = text.indexOf(closing, at + 1)) {
    if (/[\r\n]/.test(text.slice(open, at))) break;

    if (text[at - 1] !== "\\") return at + closing.length;
  }

  return start;
};

const openLength = (text: string, start: number): number =>
  isQuote(text[start]) ? 1 : endOf(escapedQuote, text, start) - start;

const closeOf = (text: string, start: number, isSql: boolean): number =>
  isQuote(text[start]) ? quotedEnd(text, start, isSql) : escapedEnd(text, start);

const stops: Record<Stop, RegExp> = { assign: unquotedStop, colon: colonStop, sql: sqlStop };

const stopFor = (stop: Stop): RegExp => stops[stop];

// `key: "x" more words` runs on like an unquoted `key: value`, unless another field follows.
const colonTail = (text: string, end: number): number => {
  const stop = nextIndex(colonStop, text, end);

  return stop === end ? end : nextIndex(colonStop, text, end + 1);
};

// Quoted words glued to more text are one shell word: `'abc'tail` is `abctail`.
const quotedValueEnd = (text: string, start: number, stop: Stop): number => {
  let end = start;

  while (openLength(text, end) > 0) {
    const close = closeOf(text, end, stop === "sql");

    if (close === end) return end === start ? nextIndex(lineBreak, text, start) : end;
    end = close;

    if (stop === "colon" && /[^\S\r\n]/.test(text[end] ?? "")) return colonTail(text, end);

    if (!gluedTail.test(text[end] ?? "")) return end;

    if (openLength(text, end) === 0) return nextIndex(stopFor(stop), text, end);
  }

  return end;
};

const valueEnd = (text: string, start: number, stop: Stop): number => {
  const open = openLength(text, start);

  if (text.startsWith("-----BEGIN", start + open)) {
    const pemClose = pemEnd(text, start);

    const end = text.startsWith(text.slice(start, start + open), pemClose)
      ? pemClose + open
      : pemClose;

    if (!gluedTail.test(text[end] ?? "")) return end;

    return openLength(text, end) > 0
      ? quotedValueEnd(text, end, stop)
      : nextIndex(stopFor(stop), text, end);
  }

  if (open > 0) return quotedValueEnd(text, start, stop);

  return nextIndex(stopFor(stop), text, start);
};

// A value left empty at a line break, or a YAML block scalar, continues on deeper lines.
const indentedBlock = (text: string, indent: number, from: number): Range | undefined => {
  let first = -1;
  let end = from;

  for (let at = from; isBreak(text[at]);) {
    const lineStart = at + (text[at] === "\r" && text[at + 1] === "\n" ? 2 : 1);
    const content = endOf(spaces, text, lineStart);
    const lineEnd = nextIndex(lineBreak, text, content);

    if (content < lineEnd && content - lineStart <= indent) break;

    if (content < lineEnd && first < 0) first = content;

    if (content < lineEnd) end = lineEnd;
    at = lineEnd;
  }

  return first < 0 ? undefined : { start: first, end };
};

const indentOf = (text: string, at: number): number => {
  const lineStart = at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;

  return endOf(spaces, text, lineStart) - lineStart;
};

const sourceFile = /\.[cm]?[jt]sx?$/;

// `auth.ts:42:10` is a source location, not the value of a key named `auth.ts`.
const location = /\d+(?::\d+)?\)?(?![\w:?&#=])/y;

const numericPair = /^\d+:\d+$/;

const userCredential = (text: string, start: number, tokens: RegExp): Range | undefined => {
  if (!isQuote(text[start])) {
    const end = valueEnd(text, start, "assign");
    const value = text.slice(start, end);
    const colon = value.indexOf(":");

    return colon < 0 || numericPair.test(value)
      ? undefined
      : credential(text, start + colon + 1, end);
  }

  const close = quotedEnd(text, start);

  if (close === start) return credential(text, start, nextIndex(lineBreak, text, start));

  tokens.lastIndex = close;
  const colon = text.slice(start, close - 1).indexOf(":");

  return colon < 0 ? undefined : credential(text, start + colon + 1, close - 1);
};

const recent = (text: string, at: number): string => text.slice(Math.max(0, at - 256), at);

// `-p` is a password only for the MySQL clients (attached) and sshpass (separate).
const passwordFlag = (text: string, index: number, start: number, attached: boolean) => {
  const before = recent(text, index);

  const context = attached
    ? /\b(?:mysql|mariadb)\w*\b[^\r\n]*$/i.test(before)
    : /\bsshpass[^\S\r\n]+$/.test(before);

  return context ? credential(text, start, valueEnd(text, start, "assign")) : undefined;
};

const flagCredential = (
  text: string,
  name: string,
  index: number,
  tokens: RegExp
): Range | undefined => {
  const offset = tokens.lastIndex;
  const attached = name.length === 2 && !/[\s=]/.test(text[offset] ?? " ");
  const start = attached ? offset : endOf(spaces, text, offset + Number(text[offset] === "="));

  if (/^(?:-[uU]|--user|--proxy-user)$/.test(name)) return userCredential(text, start, tokens);

  if (name === "-p") return passwordFlag(text, index, start, attached);

  if (name.length === 2 || !sensitive(name)) return;

  return credential(text, start, valueEnd(text, endOf(bearerValue, text, start), "assign"));
};

type Pair = {
  readonly text: string;
  readonly label: string;
  readonly before: number;
  readonly offset: number;
  readonly separator: string;
};

// The value of a quoted `"Authorization: Bearer x"` stops at the quote that opened it.
const openerEnd = (text: string, start: number, end: number, opener: string | undefined) => {
  if (opener === undefined || !isQuote(opener)) return end;
  const close = text.indexOf(opener, start);

  return close < 0 || close > end ? end : close;
};

const schemeOnly = /[!#$%&'*+.^_`|~\w-]*[^\S\r\n]*/y;

// An HTTP header left empty at a line break continues on whitespace-led lines.
const headerValue = ({ text, before }: Pair, start: number) => {
  const open = openLength(text, start);

  if (open > 0) {
    const close = closeOf(text, start, false);

    if (close > start) return { inner: start + open, end: close - open, close };
    const line = nextIndex(lineBreak, text, start);

    return { inner: start + open, end: line, close: line };
  }

  const end = nextIndex(lineOrOpener(text[before - 1]), text, start);

  const folded = endOf(schemeOnly, text, start) === end && isBreak(text[end]);
  const fold = folded ? indentedBlock(text, 0, end) : undefined;

  return { inner: start, end: fold?.end ?? end, close: fold?.end ?? end };
};

const headerCredential = (pair: Pair, start: number): Range | undefined => {
  const { text, label } = pair;
  const value = headerValue(pair, start);

  if (/cookies?$/i.test(label)) return credential(text, start, value.close);

  const afterScheme = endOf(httpScheme, text, value.inner);

  if (afterScheme === value.inner || afterScheme >= value.end) {
    return credential(text, start, value.close);
  }

  return credential(text, afterScheme, value.end);
};

const isHeader = ({ text, label, separator, offset }: Pair): boolean => {
  if (/(?:^|[-_.])authorization$/i.test(label)) {
    if (separator === ":") return true;
    const start = endOf(spaces, text, offset);

    return endOf(httpScheme, text, start) > start;
  }

  return separator === ":" && /(?:^|[-_.])cookies?$/i.test(label);
};

const blockValue = (pair: Pair, start: number): Range | undefined => {
  const { text, before } = pair;
  const indicator = endOf(blockIndicator, text, start);
  const from = indicator > start ? indicator : start;

  if (from !== text.length && !isBreak(text[from])) return;

  const block = indentedBlock(text, indentOf(text, before), from);

  if (block === undefined)
    return indicator > start ? credential(text, start, indicator) : undefined;

  return credential(text, indicator > start ? start : block.start, block.end);
};

// `\npassword=` in escaped text: the `n` belongs to the escape, not the key.
const keyName = (text: string, label: string, before: number): string =>
  decodeLabel(text[before - 1] === "\\" && /^[ntr]/.test(label) ? label.slice(1) : label);

const decodeLabel = (label: string): string =>
  label.includes("\\u")
    ? label.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16))
      )
    : label;

const pairCredential = (pair: Pair): Range | undefined => {
  const { text, label, before, separator } = pair;

  const keyRange = vendorToken.test(label)
    ? { start: before, end: before + label.length }
    : undefined;

  const source = sourceFile.test(label);

  if (!sensitive(keyName(text, label, before).replace(sourceFile, ""))) return keyRange;

  if (source && endOf(location, text, pair.offset) > pair.offset) return keyRange;

  const offset = pair.offset + Number(separator === "=" && text[pair.offset] === ">");
  const start = endOf(spaces, text, offset);

  if (isHeader(pair)) return headerCredential(pair, start);

  const block = separator === ":" ? blockValue(pair, start) : undefined;

  if (block !== undefined) return block;

  const end = valueEnd(
    text,
    endOf(bearerValue, text, start),
    separator === ":" ? "colon" : "assign"
  );

  const stop = openLength(text, start) > 0 ? end : openerEnd(text, start, end, text[before - 1]);

  return credential(text, keyRange?.start ?? start, stop) ?? keyRange;
};

const userinfoCredential = (text: string, match: RegExpExecArray, offset: number) => {
  const password = match[0].startsWith("//") ? /[^\s@/?#]{1,256}@/y : /[^\s@/?#:]{1,256}@/y;
  const end = endOf(password, text, offset);

  return end > offset ? credential(text, offset, end - 1) : undefined;
};

const xmlCredential = (text: string, name: string, offset: number) => {
  if (!sensitive(name)) return;
  const value = text.slice(offset, offset + 1024);
  const close = value.indexOf("</");

  return close < 0 || /[\r\n]/.test(value.slice(0, close))
    ? undefined
    : credential(text, offset, offset + close);
};

// Prose says "a basic example"; a credential has a token shape, or follows the HTTP spelling.
const looksLikeCredential = (scheme: string, token: string): boolean => {
  if (token.length >= 32) return true;

  if (/^(?:Bearer|Basic)$/.test(scheme) && token.length >= 6 && /[0-9+/=_~.-]/.test(token)) {
    return true;
  }

  return (
    token.length >= 8 &&
    (/[0-9+/=_~]/.test(token) || /[a-z].*[A-Z]|[A-Z].*[a-z].*[A-Z]/.test(token))
  );
};

const bearerCredential = (text: string, match: RegExpExecArray, offset: number) => {
  const start = endOf(spaces, text, offset);
  const end = endOf(bearerToken, text, start);

  return looksLikeCredential(match[0], text.slice(start, end))
    ? credential(text, match.index, end)
    : undefined;
};

const sqlCredential = (text: string, offset: number) => {
  const start = endOf(sqlAssign, text, endOf(spaces, text, offset));

  return credential(text, start, valueEnd(text, start, "sql"));
};

const secretRange = (text: string, match: RegExpExecArray, tokens: RegExp): Range | undefined => {
  const groups = match.groups ?? {};
  const offset = tokens.lastIndex;

  if (groups.pem !== undefined) return { start: match.index, end: pemEnd(text, offset) };

  if (groups.userinfo !== undefined) return userinfoCredential(text, match, offset);

  if (groups.flag !== undefined) return flagCredential(text, groups.flag, match.index, tokens);

  if (groups.xml !== undefined) return xmlCredential(text, groups.xml, offset);

  if (groups.label !== undefined) {
    const separator = groups.sep ?? "=";

    return pairCredential({ text, label: groups.label, before: match.index, offset, separator });
  }

  if (groups.vendor !== undefined && vendorToken.test(match[0]))
    return { start: match.index, end: offset };

  if (groups.bearer !== undefined) return bearerCredential(text, match, offset);

  if (groups.sql !== undefined) return sqlCredential(text, offset);
};

/** Replace every credential in free text with the marker, keeping the text around it. */
export const redactText = (text: string): string => {
  const tokens = tokenPattern;
  tokens.lastIndex = 0;
  let match = tokens.exec(text);

  if (match === null) return text;

  const chunks: string[] = [];
  let copied = 0;

  for (; match; match = tokens.exec(text)) {
    const url = match.groups?.url;

    if (url !== undefined) {
      const safeUrl = scrubUrl(url);

      if (url === safeUrl) continue;
      chunks.push(text.slice(copied, match.index), safeUrl);
      copied = tokens.lastIndex;
      continue;
    }

    const range = secretRange(text, match, tokens);

    if (range === undefined || range.start < copied) continue;

    chunks.push(text.slice(copied, range.start), marker);
    copied = range.end;
    tokens.lastIndex = Math.max(tokens.lastIndex, copied);
  }

  return copied === 0 ? text : chunks.join("") + text.slice(copied);
};
