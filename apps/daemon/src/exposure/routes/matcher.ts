/**
 * Next.js matchers (`config.matcher`, Clerk's `createRouteMatcher`) as three-valued predicates. A
 * checkout's strings are never compiled as regex: a bounded path-to-regexp grammar is matched in
 * one pass per piece, and anything outside it answers `unknown`, never a guess.
 */

/** `unknown`: the matcher uses syntax outside the grammar, or the path is over the cap. */
export type Coverage = "yes" | "no" | "unknown";

/** In a route pattern's path: any one segment (`[id]`), and one or more (`[...slug]`). */
export const ANY_SEGMENT = "\u0001";

export const ANY_SEGMENTS = "\u0002";

const MAX_MATCHER = 256;

/** At most this many pieces, so one match is at most pieces × path length steps. */
const MAX_PIECES = 16;

/** Longer paths are `unknown`. */
export const MAX_MATCHED_PATH = 2_048;

/** `segment`: `[^/]+`; `dotless`: a segment without `.` (`.:ext`); `digits`: `\d+`; `any`: `.*`; `some`: `.+`. */
type Pattern = "segment" | "dotless" | "digits" | "any" | "some";

type Modifier = "" | "?" | "*" | "+";

interface Param {
  readonly kind: "param";
  /** The `/` or `.` before it, which path-to-regexp makes part of the parameter. */
  readonly prefix: string;
  readonly pattern: Pattern;
  readonly modifier: Modifier;
}

export type Piece =
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "choice"; readonly options: ReadonlyArray<string> }
  | Param;

/** The custom parameter patterns understood; any other is `unknown`. */
const PATTERNS = new Map<string, Pattern>([
  ["\\d+", "digits"],
  ["\\d{1,}", "digits"],
  ["[^/]+", "segment"],
  ["[^\\/]+", "segment"],
  [".*", "any"],
  [".+", "some"],
]);

const MODIFIERS = new Set(["?", "*", "+"]);

/** Characters with a meaning this grammar doesn't model. */
const UNSUPPORTED = new Set(["*", "+", "?", "{", "}", "\\", "[", "]", "|", "^", "$"]);

/** `(admin|staff)`: plain alternatives. */
const CHOICE = /^[\w~-]+(?:\|[\w~-]+)*$/;

const NAME = /^\w+/;

/** `/((?!api|_next/static|favicon.ico).*)`: every path but those prefixes. */
const EXCLUDING = /^\/\(\(\?!([^()]*)\)\.\*\)$/;

/** An exclusion alternative: word characters, `/`, `-`, `~`, `\.` (a dot) and `.` (any one). */
const EXCLUSION = /^(?:[\w/~-]|\\\.|\.)+$/;

class Unsupported extends Error {}

interface Cursor {
  readonly matcher: string;
  at: number;
  literal: string;
  readonly pieces: Array<Piece>;
}

const flush = (cursor: Cursor) => {
  if (cursor.literal !== "") cursor.pieces.push({ kind: "literal", text: cursor.literal });
  cursor.literal = "";
};

const modifierAt = (cursor: Cursor): Modifier => {
  const char = cursor.matcher[cursor.at] ?? "";

  if (!MODIFIERS.has(char)) return "";
  cursor.at += 1;

  // SAFETY: MODIFIERS holds exactly the non-empty Modifier values.
  return char as Modifier;
};

/** `(...)` from `cursor.at`, returning its body. */
const groupAt = (cursor: Cursor) => {
  const close = cursor.matcher.indexOf(")", cursor.at);

  if (close === -1) throw new Unsupported();
  const body = cursor.matcher.slice(cursor.at + 1, close);
  cursor.at = close + 1;

  return body;
};

const param = (cursor: Cursor) => {
  const name = NAME.exec(cursor.matcher.slice(cursor.at + 1))?.[0];

  if (name === undefined) throw new Unsupported();
  cursor.at += 1 + name.length;
  const named = cursor.matcher[cursor.at] !== "(";
  const custom = named ? "segment" : PATTERNS.get(groupAt(cursor));

  if (custom === undefined) throw new Unsupported();
  const modifier = modifierAt(cursor);
  const prefix = /[/.]$/.test(cursor.literal) ? cursor.literal.slice(-1) : "";

  // path-to-regexp refuses adjacent params; after text without `/`, a default param can't hold that text.
  if (named && prefix === "" && !cursor.literal.includes("/")) throw new Unsupported();
  cursor.literal = cursor.literal.slice(0, cursor.literal.length - prefix.length);

  if (prefix === "" && (modifier === "*" || modifier === "+")) throw new Unsupported();
  const pattern = named && prefix === "." ? "dotless" : custom;
  flush(cursor);
  cursor.pieces.push({ kind: "param", prefix, pattern, modifier });
};

const group = (cursor: Cursor) => {
  const body = groupAt(cursor);

  if (modifierAt(cursor) !== "") throw new Unsupported();
  flush(cursor);
  const pattern = PATTERNS.get(body);

  if (pattern === "any" || pattern === "some")
    cursor.pieces.push({ kind: "param", prefix: "", pattern, modifier: "" });
  else if (CHOICE.test(body)) cursor.pieces.push({ kind: "choice", options: body.split("|") });
  else throw new Unsupported();
};

/** The matcher's pieces, or undefined when it uses anything outside the grammar. */
const piecesOf = (matcher: string): ReadonlyArray<Piece> | undefined => {
  const cursor: Cursor = { matcher, at: 0, literal: "", pieces: [] };

  try {
    while (cursor.at < matcher.length) {
      const char = matcher[cursor.at] ?? "";

      if (char === ":") param(cursor);
      else if (char === "(") group(cursor);
      else if (UNSUPPORTED.has(char)) throw new Unsupported();
      else {
        cursor.literal += char;
        cursor.at += 1;
      }
    }
  } catch (error) {
    if (error instanceof Unsupported) return undefined;
    throw error;
  }

  flush(cursor);

  return cursor.pieces.length > MAX_PIECES ? undefined : cursor.pieces;
};

type Reached = ReadonlyArray<boolean>;

const fillFrom = (next: Array<boolean>, from: number) => {
  for (let index = from; index < next.length; index++) next[index] = true;
};

const literalStep = (text: string, path: string, reached: Reached, next: Array<boolean>) =>
  reached.forEach((on, at) => {
    if (on && path.startsWith(text, at)) next[at + text.length] = true;
  });

const isDigit = (char: string) => char >= "0" && char <= "9";

const notSlash = (char: string) => char !== "/" && char !== ANY_SEGMENTS;

/** A route's `[id]` may hold a dot, so it never surely matches `dotless`. */
const dotless = (char: string) => notSlash(char) && char !== "." && char !== ANY_SEGMENT;

const unitTest = (piece: Param, repeat: boolean) => {
  if (piece.pattern === "digits") return isDigit;

  if (piece.pattern === "dotless") return dotless;

  // Only `/:p*` and `/:p+` cover any number of segments.
  return (char: string) =>
    notSlash(char) || (char === ANY_SEGMENTS && repeat && piece.prefix === "/");
};

/** `.*` or `.+` after its prefix: repeating it reaches nothing more. */
const wideStep = (piece: Param, path: string, reached: Reached, next: Array<boolean>) => {
  const start = reached.findIndex((on, at) => on && path.startsWith(piece.prefix, at));

  if (start !== -1)
    fillFrom(next, start + piece.prefix.length + (piece.pattern === "some" ? 1 : 0));
};

/**
 * Segments or digits, repeated for `*` and `+`: left to right, a unit starts where an earlier
 * one (or the previous piece) ended, so each position is visited once.
 */
const runStep = (piece: Param, path: string, reached: Reached, next: Array<boolean>) => {
  const repeat = piece.modifier === "*" || piece.modifier === "+";

  const ok = unitTest(piece, repeat);

  const starts = Array.from({ length: path.length + 2 }, () => false);
  let body = Number.POSITIVE_INFINITY;

  for (let at = 0; at < path.length; at++) {
    if (
      (reached[at] === true || (repeat && next[at] === true)) &&
      path.startsWith(piece.prefix, at)
    )
      starts[at + piece.prefix.length] = true;

    if (starts[at] === true) body = Math.min(body, at);

    if (!ok(path[at] ?? "")) body = Number.POSITIVE_INFINITY;
    else if (body <= at) next[at + 1] = true;
  }
};

/** Positions reachable after `piece`, from the reachable ones. */
const step = (piece: Piece, path: string, reached: Reached) => {
  const next = Array.from({ length: reached.length }, () => false);

  if (piece.kind === "literal") literalStep(piece.text, path, reached, next);
  else if (piece.kind === "choice")
    for (const option of piece.options) literalStep(option, path, reached, next);
  else {
    if (piece.modifier === "?" || piece.modifier === "*")
      reached.forEach((on, at) => (next[at] ||= on));

    if (piece.pattern === "any" || piece.pattern === "some") wideStep(piece, path, reached, next);
    else runStep(piece, path, reached, next);
  }

  return next;
};

/** Characters path-to-regexp's delimiters or `.` treat specially; a path holding one is `unknown`. */
const UNSURE_PATH = /[#?\n\r\u2028\u2029]/;

/** Whether a path is too long, or holds a character this grammar doesn't model. */
export const unsurePath = (path: string) =>
  path.length > MAX_MATCHED_PATH || UNSURE_PATH.test(path);

/** Whether an exclusion alternative is a prefix of `rest`: surely, maybe (a route's segment), or not. */
const excludes = (alternative: string, rest: string): Coverage => {
  const tokens = alternative.match(/\\\.|./g) ?? [];

  for (const [index, token] of tokens.entries()) {
    const char = rest[index];

    if (char === ANY_SEGMENT || char === ANY_SEGMENTS) return "unknown";

    if (char === undefined || (token !== "." && token.at(-1) !== char)) return "no";
  }

  return "yes";
};

const unknown = (): Coverage => "unknown";

const exclusionMatcher = (alternatives: ReadonlyArray<string>) => {
  if (!alternatives.every((alternative) => EXCLUSION.test(alternative))) return unknown;

  return (path: string): Coverage => {
    if (!path.startsWith("/")) return "no";
    const found = alternatives.map((alternative) => excludes(alternative, path.slice(1)));

    if (found.includes("yes")) return "no";

    return found.includes("unknown") ? "unknown" : "yes";
  };
};

/** A matcher read: its pieces, or the exclusion form's test; undefined outside the grammar. */
export type Compiled =
  | { readonly kind: "pieces"; readonly pieces: ReadonlyArray<Piece> }
  | { readonly kind: "excluding"; readonly test: (path: string) => Coverage };

export const compile = (matcher: string): Compiled | undefined => {
  if (
    matcher.length > MAX_MATCHER ||
    matcher.includes(ANY_SEGMENT) ||
    matcher.includes(ANY_SEGMENTS)
  )
    return undefined;
  const excluding = EXCLUDING.exec(matcher);

  if (excluding !== null)
    return { kind: "excluding", test: exclusionMatcher((excluding[1] ?? "").split("|")) };
  const pieces = piecesOf(matcher);

  return pieces === undefined ? undefined : { kind: "pieces", pieces };
};

/** Whether the pieces match all of `path`, one pass per piece; as Next.js, one trailing `/` is optional. */
export const matches = (pieces: ReadonlyArray<Piece>, path: string) => {
  let reached = Array.from({ length: path.length + 1 }, (_, at) => at === 0);

  for (const piece of pieces) reached = step(piece, path, reached);

  return reached[path.length] === true || (path.endsWith("/") && reached[path.length - 1] === true);
};

const MAX_PREFIXES = 32;

/**
 * The literal text every match starts with, one per choice taken; undefined when too many.
 * `complete` when the matcher has no parameter, so each prefix is a whole match.
 */
export const literalPrefixes = (pieces: ReadonlyArray<Piece>) => {
  let prefixes = [""];

  for (const piece of pieces) {
    if (piece.kind === "param") return { prefixes, complete: false };
    const options = piece.kind === "literal" ? [piece.text] : piece.options;
    prefixes = prefixes.flatMap((prefix) => options.map((option) => prefix + option));

    if (prefixes.length > MAX_PREFIXES) return undefined;
  }

  return { prefixes, complete: true };
};

/** Whether `matcher` covers a concrete path; syntax outside the grammar covers `unknown`. */
export const pathMatcher = (matcher: string): ((path: string) => Coverage) => {
  const compiled = compile(matcher);

  if (compiled === undefined) return unknown;

  return (path) => {
    if (unsurePath(path)) return "unknown";

    if (compiled.kind === "excluding") return compiled.test(path);

    return matches(compiled.pieces, path) ? "yes" : "no";
  };
};
