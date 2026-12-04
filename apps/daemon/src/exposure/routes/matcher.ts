/**
 * Next.js matchers (`config.matcher`, Clerk's `createRouteMatcher`) as predicates. A checkout's
 * strings are never compiled as regex: only path-to-regexp tokens become wildcards.
 */

/** `/((?!api|_next/static|favicon.ico).*)`: every path but those prefixes. */
const EXCLUDING = /^\/\(\(\?!([^()]*)\)\.\*\)$/;

const TOKEN = /\/:\w+\*|\/:\w+\+|:\w+|\(\.\*\)|\.\*/g;

/** A matcher with more wildcards than this matches nothing rather than risk slow matching. */
const MAX_WILDCARDS = 8;

const MAX_MATCHER = 256;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const WILDCARDS = new Map([
  ["(.*)", ".*"],
  [".*", ".*"],
]);

const wildcard = (token: string) => {
  if (token.endsWith("*") && token.startsWith("/:")) return "(?:/.*)?";

  if (token.endsWith("+")) return "(?:/.+)";

  return WILDCARDS.get(token) ?? "[^/]+";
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

  const tokens = matcher.match(TOKEN) ?? [];

  if (tokens.length > MAX_WILDCARDS) return never;
  const literals = matcher.split(TOKEN).map(escape);

  const pattern = literals.reduce(
    (built, literal, index) =>
      `${built}${literal}${index < tokens.length ? wildcard(tokens[index]!) : ""}`,
    ""
  );

  const regexp = new RegExp(`^${pattern}$`);

  return (path) => regexp.test(path);
};
