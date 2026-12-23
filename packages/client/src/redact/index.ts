/** Secret redaction shared by the Daemon's receiver and every Self-Trace recorder (ENG-754). */
import {
  configSet,
  configSetCredential,
  flag,
  flagCredential,
  netUse,
  netUseCredential,
} from "./commands.ts";
import {
  bearer,
  bearerCredential,
  call,
  callCredential,
  netrcCredential,
  sql,
  sqlCredential,
  tuple,
  tupleCredential,
  userinfo,
  userinfoCredential,
  xml,
  xmlCredential,
} from "./forms.ts";
import { sensitive, vendorToken } from "./keys.ts";
import { numbered } from "./numbered.ts";
import { key, pairCredential, separatorOf } from "./pairs.ts";
import { forgetLine, lineBreak, marker, nextIndex, pemEnd, type Range } from "./scan.ts";
import { scrubUrl, urlToken } from "./urls.ts";

export { sensitive } from "./keys.ts";

export { redactUrls } from "./urls.ts";

const pem = /-----BEGIN[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;

// `$` comes last and always matches at the end, so a null from `exec` means the engine gave up.
const tokenSource = (keySource: string): string =>
  [
    `(?<pem>${pem.source})`,
    `(?<url>${urlToken.source})`,
    `(?<userinfo>${userinfo.source})`,
    `(?<netuse>${netUse.source})`,
    `(?<configset>${configSet.source})`,
    `(?<flag>${flag.source})`,
    xml.source,
    `(?<tuple>${tuple.source})`,
    keySource,
    call.source,
    `(?<sql>${sql.source})`,
    `(?<bearer>${bearer.source})`,
    `(?<vendor>${vendorToken.source})`,
    "(?<end>$)",
  ].join("|");

/** The scanner's pattern around a key rule; tests pass one that makes the engine give up. */
export const tokensWith = (keySource: string) => {
  const { source, at } = numbered(tokenSource(keySource));

  return {
    pattern: new RegExp(source, "gi"),
    pem: at("pem"),
    url: at("url"),
    userinfo: at("userinfo"),
    netuse: at("netuse"),
    configset: at("configset"),
    flag: at("flag"),
    xml: at("xml"),
    xattrs: at("xattrs"),
    tlabel: at("tlabel"),
    kpre: at("kpre"),
    label: at("label"),
    sep: at("sep"),
    call: at("call"),
    sql: at("sql"),
    bearer: at("bearer"),
    vendor: at("vendor"),
    end: at("end"),
  };
};

/** The scanner's pattern and the number of each of its groups. */
export type Tokens = ReturnType<typeof tokensWith>;

type Found = { readonly text: string; readonly match: RegExpExecArray; readonly offset: number };

const formRange = ({ text, match, offset }: Found, tokens: Tokens) => {
  const element = match[tokens.xml];

  if (element !== undefined) return xmlCredential(text, element, match[tokens.xattrs], offset);
  const head = match[tokens.tlabel];

  if (head !== undefined) return tupleCredential(text, head, match.index, offset);
  const name = match[tokens.call];

  if (name !== undefined) return callCredential(text, name, offset);

  if (match[tokens.vendor] !== undefined && vendorToken.test(match[0])) {
    return { start: match.index, end: offset };
  }

  if (match[tokens.bearer] !== undefined) return bearerCredential(text, match, offset);

  if (match[tokens.sql] !== undefined) {
    return sqlCredential(text, match, offset) ?? netrcCredential(text, match, offset);
  }
};

const keyRange = (found: Found, tokens: Tokens, label: string): Range | undefined => {
  const { text, match, offset } = found;
  const before = match.index + (match[tokens.kpre]?.length ?? 0);
  const separator = separatorOf(match[tokens.sep]);

  return pairCredential({ text, label, before, offset, separator });
};

const commandRange = (found: Found, tokens: Tokens): Range | undefined => {
  const { text, match, offset } = found;

  if (match[tokens.netuse] !== undefined) return netUseCredential(text, offset);

  if (match[tokens.configset] !== undefined) return configSetCredential(text, offset);
  const name = match[tokens.flag];

  if (name !== undefined) return flagCredential(text, name, match.index, tokens.pattern);
  const label = match[tokens.label];

  return label === undefined ? formRange(found, tokens) : keyRange(found, tokens, label);
};

const secretRange = (text: string, match: RegExpExecArray, tokens: Tokens): Range | undefined => {
  const offset = tokens.pattern.lastIndex;

  if (match[tokens.pem] !== undefined) return { start: match.index, end: pemEnd(text, offset) };

  if (match[tokens.userinfo] === undefined) return commandRange({ text, match, offset }, tokens);
  const label = match[0].slice(0, -1);

  if (!sensitive(label)) return userinfoCredential(text, match, offset);

  return pairCredential({ text, label, before: match.index, offset, separator: ":" });
};

/** The least hidden when the engine gives up, before the line's end; it doubles per give-up. */
const GIVE_UP_STEP = 4096;

type Scan = { tokens: Tokens; chunks: string[] | undefined; copied: number; step: number };

const push = (scan: Scan, kept: string, replaced: string) => {
  scan.chunks ??= [];
  scan.chunks.push(kept, replaced);
};

// Scan on from a line break, never from the middle of a value, and past an open PEM block.
const resumeAt = (text: string, start: number, step: number): number => {
  const line = nextIndex(lineBreak, text, Math.min(text.length, start + step));
  const hidden = text.slice(start, line);
  const begin = hidden.lastIndexOf("-----BEGIN");

  return begin > hidden.lastIndexOf("-----END") ? pemEnd(text, start + begin + 10) : line;
};

// The engine gave up at or after `from`: hide a stretch and scan on with a fresh pattern.
// Why a fresh one, and why never pass the text through: ADR 0094, Storage (ENG-1516).
const failClosed = (text: string, scan: Scan, from: number) => {
  const start = Math.max(from, scan.copied);
  const resume = resumeAt(text, start, scan.step);
  const { pattern } = scan.tokens;

  push(scan, text.slice(scan.copied, start), marker);
  scan.copied = resume;
  scan.step *= 2;
  scan.tokens = { ...scan.tokens, pattern: new RegExp(pattern.source, pattern.flags) };
  scan.tokens.pattern.lastIndex = resume;
};

const redactUrl = (text: string, match: RegExpExecArray, url: string, scan: Scan) => {
  const safeUrl = scrubUrl(url);

  if (url === safeUrl) return;
  push(scan, text.slice(scan.copied, match.index), safeUrl);
  scan.copied = scan.tokens.pattern.lastIndex;
};

const redactMatch = (text: string, match: RegExpExecArray, scan: Scan) => {
  const { tokens } = scan;
  const url = match[tokens.url];

  if (url !== undefined) return redactUrl(text, match, url, scan);
  const range = secretRange(text, match, tokens);

  if (range === undefined || range.start < scan.copied) return;

  push(
    scan,
    text.slice(scan.copied, range.start),
    range.keep === true ? text.slice(range.start, range.end) : marker
  );
  scan.copied = range.end;
  tokens.pattern.lastIndex = Math.max(tokens.pattern.lastIndex, scan.copied);
};

const redactTokens = (text: string, scan: Scan): string => {
  scan.tokens.pattern.lastIndex = 0;

  for (;;) {
    const from = scan.tokens.pattern.lastIndex;
    const match = scan.tokens.pattern.exec(text);
    const ended = match?.[scan.tokens.end] !== undefined;

    if (match === null) failClosed(text, scan, from);
    else if (!ended) redactMatch(text, match, scan);

    if (ended || scan.copied >= text.length) break;
  }

  return scan.chunks === undefined ? text : scan.chunks.join("") + text.slice(scan.copied);
};

/**
 * `redactText` with a given scanner pattern: the seam for the fail-closed tests (ENG-1516).
 * Returns the pattern to use next, which is a fresh one after a give-up.
 */
export const redactWith = (text: string, tokens: Tokens) => {
  const scan: Scan = { tokens, chunks: undefined, copied: 0, step: GIVE_UP_STEP };

  try {
    return { text: redactTokens(text, scan), tokens: scan.tokens };
  } finally {
    forgetLine();
  }
};

let shipped = tokensWith(key.source);

/** Replace every credential in free text with the marker, keeping the text around it. */
export const redactText = (text: string): string => {
  const redacted = redactWith(text, shipped);

  shipped = redacted.tokens;

  return redacted.text;
};
