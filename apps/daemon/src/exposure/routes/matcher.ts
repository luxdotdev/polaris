/**
 * Next.js matchers (`config.matcher`, Clerk's `createRouteMatcher`) as predicates. A checkout's
 * strings are never compiled as regex: path-to-regexp tokens become pieces of a linear matcher.
 */

/** `/((?!api|_next/static|favicon.ico).*)`: every path but those prefixes. */
const EXCLUDING = /^\/\(\(\?!([^()]*)\)\.\*\)$/;

const TOKEN = /\/:\w+\*|\/:\w+\+|:\w+|\(\.\*\)|\.\*/g;

/** A matcher with more wildcards than this matches nothing. */
const MAX_WILDCARDS = 8;

const MAX_MATCHER = 256;

/** Longer paths match nothing, so one match is at most pieces × this many steps. */
export const MAX_MATCHED_PATH = 2_048;

/**
 * `any`: anything; `segment`: one or more non-slash characters (`:id`); `rest`: `/` and one or
 * more characters (`/:path+`); `optional`: nothing, or `/` and anything (`/:path*`).
 */
type Piece =
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "any" | "segment" | "rest" | "optional" };

const pieceOf = (token: string): Piece => {
  if (token.startsWith("/:") && token.endsWith("*")) return { kind: "optional" };

  if (token.startsWith("/:") && token.endsWith("+")) return { kind: "rest" };

  return token.startsWith(":") ? { kind: "segment" } : { kind: "any" };
};

const piecesOf = (matcher: string): ReadonlyArray<Piece> => {
  const tokens = matcher.match(TOKEN) ?? [];

  return matcher
    .split(TOKEN)
    .flatMap((text, index) => [
      ...(text === "" ? [] : [{ kind: "literal" as const, text }]),
      ...(index < tokens.length ? [pieceOf(tokens[index]!)] : []),
    ]);
};

/** Every position from `from` on is reachable. */
const fillFrom = (next: Array<boolean>, from: number) => {
  for (let index = from; index < next.length; index++) next[index] = true;
};

type Reached = ReadonlyArray<boolean>;

const literalStep = (text: string, path: string, reached: Reached, next: Array<boolean>) =>
  reached.forEach((on, at) => {
    if (on && path.startsWith(text, at)) next[at + text.length] = true;
  });

const segmentStep = (path: string, reached: Reached, next: Array<boolean>) => {
  let open = false;

  for (let at = 0; at < path.length; at++) {
    open = (open || reached[at] === true) && path[at] !== "/";

    if (open) next[at + 1] = true;
  }
};

/** `/:p*` (optional) or `/:p+` (rest): from the first reached slash on. */
const tailStep = (optional: boolean, path: string, reached: Reached, next: Array<boolean>) => {
  const slash = reached.findIndex((on, at) => on && path[at] === "/");

  if (optional) reached.forEach((on, at) => (next[at] ||= on));

  if (slash !== -1) fillFrom(next, slash + (optional ? 1 : 2));
};

/** Positions reachable after `piece`, from the reachable ones: one pass over the path. */
const step = (piece: Piece, path: string, reached: Reached) => {
  const next = Array.from({ length: reached.length }, () => false);
  const first = reached.indexOf(true);

  if (first === -1) return next;

  if (piece.kind === "literal") literalStep(piece.text, path, reached, next);
  else if (piece.kind === "segment") segmentStep(path, reached, next);
  else if (piece.kind === "any") fillFrom(next, first);
  else tailStep(piece.kind === "optional", path, reached, next);

  return next;
};

const never = () => false;

/** Whether `matcher` covers a path; an unsupported or oversized matcher covers none. */
export const pathMatcher = (matcher: string): ((path: string) => boolean) => {
  if (matcher.length > MAX_MATCHER) return never;
  const excluding = EXCLUDING.exec(matcher);

  if (excluding !== null) {
    const prefixes = (excluding[1] ?? "").split("|").filter((prefix) => prefix !== "");

    return (path) => !prefixes.some((prefix) => path.slice(1).startsWith(prefix));
  }

  const pieces = piecesOf(matcher);

  if (pieces.filter((piece) => piece.kind !== "literal").length > MAX_WILDCARDS) return never;

  return (path) => {
    if (path.length > MAX_MATCHED_PATH) return false;
    let reached = Array.from({ length: path.length + 1 }, (_, at) => at === 0);

    for (const piece of pieces) reached = step(piece, path, reached);

    return reached[path.length] === true;
  };
};
