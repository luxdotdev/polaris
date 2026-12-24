/** The SQL an approval shows: exactly what runs, with only whole literals hidden (ADR 0091, V-556). */
import { scrubCredentials } from "@polaris/protocol";
import { Redacted } from "effect";
import { liveRedaction } from "../secrets/liveRedaction.ts";
import { scrubCellText } from "./cellText.ts";
import { readTokens, type ReadMode, type ReadToken } from "./readTokens.ts";
import { writeError } from "./writeSql.ts";

/** Longer SQL is refused: an approval never shows part of a statement. */
export const APPROVAL_SQL_LIMIT = 32_000;

export const HIDDEN_LITERAL = "[redacted]";

export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface ApprovalText {
  readonly text: string;
  /** Where `text` holds a stand-in for a hidden literal. */
  readonly hidden: ReadonlyArray<Range>;
}

interface Literal extends Range {
  readonly number: boolean;
  /** The JSON key an operator reads, as in `data->>'password'`: a name, not a value. */
  readonly key: boolean;
}

type Known = ReadonlyArray<Redacted.Redacted<string>>;

export interface ApprovalContext {
  readonly known: Known;
  /** Where a literal stands for a credential; undefined when any literal may. */
  readonly credentials: ReadonlyArray<Range> | undefined;
  /** The target's own schema, table and column names: showing one tells nobody a secret. */
  readonly names?: ReadonlyArray<string>;
  /** The statement defines a routine, whose body is a literal but also code. */
  readonly routine?: boolean;
}

const NUMBER =
  /^(?:0x[\da-f_]+|0o[0-7_]+|0b[01_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?\d+)?)/i;

/** MySQL writes binary strings as `0x…` and `0b…`; `0X…` is a name there. */
const MYSQL_BYTES = /^0(?:x[\da-fA-F]+|b[01]+)$/;

/** Formatting that reorders the text around it. */
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

const FORMAT = /[\p{Cf}\p{Zl}\p{Zp}]/u;

/** PostgreSQL ends a line comment at a lone carriage return, which a card may show as a blank. */
const ODD_BREAK = /\r(?!\n)|[\f\v]/;

const JSON_KEY = new Set(["->", "->>", "#>", "#>>"]);

const parameter = "Pass the value as a parameter instead.";

const unreadable = () =>
  writeError(
    "Polaris can't read this statement well enough to show it for approval.",
    `Close every quote and comment, and use plain string literals. ${parameter}`
  );

/** What a digit follows when it belongs to a name or a parameter, as in `$1` and `?1`. */
const JOINED = { postgres: /[$\w]/, mysql: /[@$\w]/, sqlite: /[$:?@\w]/ };

const startsNumber = (sql: string, token: ReadToken, mode: ReadMode) => {
  const before = sql[token.start - 1] ?? "";

  if (JOINED[mode.engine].test(before)) return false;

  if (mode.engine === "mysql" && token.kind === "word")
    return before !== "." && MYSQL_BYTES.test(sql.slice(token.start, token.end));

  return token.kind !== "name" && token.kind !== "literal";
};

/** The operator written directly before `start`, over blanks. */
const operatorBefore = (sql: string, start: number) =>
  sql.slice(0, start).match(/[-#>]+(?=[ \t\r\n]*$)/)?.[0] ?? "";

function literals(sql: string, tokens: ReadonlyArray<ReadToken>, mode: ReadMode) {
  const found: Literal[] = [];
  let read = 0;

  for (const token of tokens) {
    if (token.start < read) continue;

    if (token.kind === "literal") {
      const key = JSON_KEY.has(operatorBefore(sql, token.start));
      found.push({ start: token.start, end: token.end, number: false, key });
      continue;
    }

    if (!startsNumber(sql, token, mode)) continue;
    const number = sql.slice(token.start).match(NUMBER)?.[0];

    if (number === undefined) continue;
    read = token.start + number.length;
    found.push({ start: token.start, end: read, number: true, key: false });
  }

  return found;
}

/** PostgreSQL joins literals over a line break, and what lies between them may be a comment. */
function continued(sql: string, literal: Literal) {
  const raw = sql.slice(literal.start, literal.end);

  if (!raw.startsWith("'")) return false;
  const escapes = /[eE]/.test(sql[literal.start - 1] ?? "");
  const inner = (escapes ? raw.replace(/\\./gs, "") : raw).slice(1, -1);

  return inner.replaceAll("''", "").includes("'");
}

/** The text that `0x…`, `x'…'` and `'\x…'` spell in hexadecimal. */
function hexText(written: string) {
  const digits = written.match(/^(?:\\x|0x)?([\da-f]+)$/i)?.[1];

  return digits === undefined ? [] : [Buffer.from(digits, "hex").toString("utf8")];
}

/** The literal's text as written, and as the server reads it: the last one joins its neighbours. */
function readings(sql: string, { start, end }: Range) {
  const raw = sql.slice(start, end);
  const quote = raw[0]!;

  if (!/['"]/.test(quote)) return [raw, ...(raw.startsWith("0x") ? hexText(raw) : [])];
  const inner = raw.slice(1, -1).replaceAll(quote + quote, quote);
  const hex = inner.startsWith("\\x") || /x/i.test(sql[start - 1] ?? "") ? hexText(inner) : [];

  return [raw, inner, ...hex, inner.replace(/\\(.)/gs, "$1")];
}

const holdsLive = (text: string) => {
  const live = liveRedaction();

  return live !== null && live.text(text) !== text;
};

/** A short secret counts only between word boundaries, as `scrubCredentials` matches it. */
function holdsKnown(text: string, known: Known) {
  if (holdsLive(text)) return true;

  return known.some((secret) => {
    const value = Redacted.value(secret);

    if (value.length === 0) return false;

    if (value.length >= 4) return text.includes(value);

    for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1))
      if (!/\w/.test(text[at - 1] ?? "") && !/\w/.test(text[at + value.length] ?? "")) return true;

    return false;
  });
}

const holdsCredential = (text: string, known: Known) =>
  holdsKnown(text, known) || scrubCredentials(text) !== text || scrubCellText(text, known) !== text;

const inside = (literal: Range, ranges: ReadonlyArray<Range> | undefined) =>
  ranges === undefined ||
  ranges.some((range) => literal.start >= range.start && literal.end <= range.end);

/** Runs of literals with only blanks between them, which MySQL joins into one. */
function adjacent(sql: string, found: ReadonlyArray<Literal>) {
  const runs: Array<Array<Literal>> = [];

  for (const literal of found) {
    const last = runs.at(-1)?.at(-1);

    if (last !== undefined && sql.slice(last.end, literal.start).trim() === "")
      runs.at(-1)!.push(literal);
    else runs.push([literal]);
  }

  return runs;
}

/** The literals to hide, each whole; a credential split over neighbouring ones hides them all. */
function hiddenLiterals(
  sql: string,
  found: ReadonlyArray<Literal>,
  context: ApprovalContext
): ReadonlyArray<Literal> {
  const { known, credentials } = context;

  const alone = (literal: Literal) =>
    readings(sql, literal).some((text) => holdsCredential(text, known));

  const hidden = new Set(
    found.filter((literal) => alone(literal) || (!literal.key && inside(literal, credentials)))
  );

  for (const run of adjacent(sql, found))
    if (
      !run.some((literal) => hidden.has(literal)) &&
      holdsKnown(run.map((literal) => readings(sql, literal).at(-1)!).join(""), known)
    )
      for (const literal of run) hidden.add(literal);

  return found.filter((literal) => hidden.has(literal));
}

/** `sql` outside `ranges`, in pieces. */
function outside(sql: string, ranges: ReadonlyArray<Range>) {
  let from = 0;

  const pieces = ranges.map(({ start, end }) => {
    const piece = sql.slice(from, start);
    from = end;

    return piece;
  });

  return [...pieces, sql.slice(from)];
}

function refuseInvisible(sql: string, found: ReadonlyArray<Literal>) {
  if (
    BIDI.test(sql) ||
    outside(sql, found).some((piece) => FORMAT.test(piece) || ODD_BREAK.test(piece))
  )
    throw writeError(
      "This statement has invisible or text-direction characters, so it can't be shown for approval as it runs.",
      `Remove those characters, and end lines with a newline. ${parameter}`
    );
}

const quotedName = ({ kind, text }: ReadToken) =>
  kind === "name" && text !== undefined ? [text] : [];

/**
 * Refuses a secret that would show in a name, a comment or an operator. The target's own names may
 * hold one (a password `app` and a schema `app`), but only within the name.
 */
function refuseOutside(
  sql: string,
  tokens: ReadonlyArray<ReadToken>,
  hidden: ReadonlyArray<Range>,
  { known, names = [] }: ApprovalContext
) {
  const own = new Set(names.map((name) => name.toLowerCase()));

  const named = tokens.filter(
    (token) => (token.kind === "word" || token.kind === "name") && own.has(token.lower)
  );

  const inName = (secret: Known[number]) =>
    names.some((name) => name.toLowerCase().includes(Redacted.value(secret).toLowerCase()));

  const elsewhere = known.filter((secret) => !inName(secret));

  const besideNames = outside(
    sql,
    [...hidden, ...named].sort((a, b) => a.start - b.start)
  );

  // What lies between tokens is blanks and comments; code such as `token=token` is no credential.
  const prose = [...outside(sql, tokens), ...tokens.flatMap(quotedName)];

  if (
    outside(sql, hidden).some((piece) => holdsKnown(piece, elsewhere)) ||
    besideNames.some((piece) => holdsKnown(piece, known)) ||
    prose.some((text) => holdsCredential(text, elsewhere))
  )
    throw writeError(
      "This statement holds a secret outside a string or number, so it can't be shown for approval.",
      `Take the secret out of the names and comments. ${parameter}`
    );
}

/** The statement for its approval card, or a DataError saying what to change. */
export function approvalText(sql: string, mode: ReadMode, context: ApprovalContext): ApprovalText {
  if (sql.length > APPROVAL_SQL_LIMIT)
    throw writeError(
      `This statement is ${sql.length.toLocaleString("en-US")} characters, too long to show for approval.`,
      `Keep it under ${APPROVAL_SQL_LIMIT.toLocaleString("en-US")} characters: pass long values as parameters, or split the write.`
    );
  const tokens = readTokens(sql, mode);

  if (tokens === undefined) throw unreadable();
  const found = literals(sql, tokens, mode);
  refuseInvisible(sql, found);
  const cuts = hiddenLiterals(sql, found, context);

  if (cuts.some((cut) => tokens.some((t) => t.start < cut.end && t.end > cut.end)))
    throw unreadable();

  if (mode.engine === "postgres" && cuts.some((cut) => continued(sql, cut)))
    throw writeError(
      "A string written over several lines holds a credential, so it can't be shown for approval.",
      `Write it as one literal. ${parameter}`
    );

  if (context.routine === true && cuts.some((cut) => !cut.number))
    throw writeError(
      "This routine holds a credential, so its code can't be shown in full for approval.",
      "Take the credential out of the routine."
    );
  refuseOutside(sql, tokens, cuts, context);

  const hidden: Range[] = [];
  const pieces = outside(sql, cuts);
  let text = "";

  for (const [i, piece] of pieces.entries()) {
    text += piece;

    if (i === cuts.length) break;

    hidden.push({ start: text.length, end: text.length + HIDDEN_LITERAL.length });
    text += HIDDEN_LITERAL;
  }

  return { text, hidden };
}

/** Whether a parameter's value was changed before it is shown. */
export const hiddenParams = (
  params: ReadonlyArray<unknown>,
  shown: ReadonlyArray<unknown>
): ReadonlyArray<number> =>
  params.flatMap((value, i) => (Bun.deepEquals(value, shown[i]) ? [] : [i]));
