/**
 * Whether a matcher covers every path of a Next.js route pattern (`/team/[id]`), not one sample.
 * `yes` and `no` are proofs over all values of its dynamic segments; anything else is `unknown`.
 */
import {
  ANY_SEGMENT,
  ANY_SEGMENTS,
  compile,
  literalPrefixes,
  matches,
  MAX_MATCHED_PATH,
  type Compiled,
  type Coverage,
} from "./matcher.ts";

/** `[[...slug]]`, `[...slug]`, `[id]`. */
const OPTIONAL_CATCH_ALL = /^\[\[\.\.\.[^\]]+\]\]$/;

const CATCH_ALL = /^\[\.\.\.[^\]]+\]$/;

const DYNAMIC = /^\[[^\].]+\]$/;

/** At most this many symbolic paths per route: each `[[...slug]]` doubles them. */
export const MAX_VARIANTS = 8;

/** The route's paths as symbolic strings, one per variant of an optional catch-all. */
const variants = (route: string): ReadonlyArray<string> | undefined => {
  if (route === "/") return ["/"];
  let built = [""];

  for (const segment of route.split("/").slice(1)) {
    if (OPTIONAL_CATCH_ALL.test(segment)) {
      if (built.length * 2 > MAX_VARIANTS) return undefined;
      built = built.flatMap((path) => [path, `${path}/${ANY_SEGMENTS}`]);
    } else if (CATCH_ALL.test(segment)) built = built.map((path) => `${path}/${ANY_SEGMENTS}`);
    else if (DYNAMIC.test(segment)) built = built.map((path) => `${path}/${ANY_SEGMENT}`);
    else if (/[[\]]/.test(segment)) return undefined;
    else built = built.map((path) => `${path}/${segment}`);
  }

  return built.map((path) => path || "/");
};

const symbolic = (path: string) => path.includes(ANY_SEGMENT) || path.includes(ANY_SEGMENTS);

/** `/team/\u0001` as the path-to-regexp pattern `/team/:p`, to test a matcher's own paths against. */
const asPattern = (variant: string) =>
  variant.replaceAll(ANY_SEGMENTS, ":p+").replaceAll(ANY_SEGMENT, ":p");

/** A parameterless matcher matches only its own paths: `no` when none of them is in the variant. */
const completeMiss = (paths: ReadonlyArray<string>, variant: string): Coverage => {
  const pattern = compile(asPattern(variant));

  if (pattern?.kind !== "pieces") return "unknown";

  return paths.some((path) => matches(pattern.pieces, path)) ? "unknown" : "no";
};

/**
 * A miss on a dynamic variant proves nothing alone (`/team/1` misses `/team/[id]` but covers one of
 * its paths), so it's `no` only when no match can start the way every path of the variant does.
 */
const missCoverage = (compiled: Compiled & { kind: "pieces" }, variant: string): Coverage => {
  const sentinel = variant
    .split("")
    .findIndex((char) => char === ANY_SEGMENT || char === ANY_SEGMENTS);

  const fixed = variant.slice(0, sentinel);
  const found = literalPrefixes(compiled.pieces);

  if (found === undefined) return "unknown";

  if (found.complete) return completeMiss(found.prefixes, variant);

  return found.prefixes.some((prefix) => prefix.startsWith(fixed) || fixed.startsWith(prefix))
    ? "unknown"
    : "no";
};

const variantCoverage = (compiled: Compiled, variant: string): Coverage => {
  if (variant.length > MAX_MATCHED_PATH) return "unknown";

  if (compiled.kind === "excluding") return compiled.test(variant);

  if (matches(compiled.pieces, variant)) return "yes";

  return symbolic(variant) ? missCoverage(compiled, variant) : "no";
};

/** Whether `matcher` covers all of a route pattern's paths. */
export const routeCoverage = (matcher: string): ((route: string) => Coverage) => {
  const compiled = compile(matcher);

  return (route) => {
    const found = compiled === undefined ? undefined : variants(route);

    if (compiled === undefined || found === undefined) return "unknown";
    const coverages = found.map((variant) => variantCoverage(compiled, variant));

    if (coverages.every((coverage) => coverage === "yes")) return "yes";

    return coverages.every((coverage) => coverage === "no") ? "no" : "unknown";
  };
};

/** What a guard covers, route pattern by route pattern. */
export type Covers = (route: string) => Coverage;

export const yes: Covers = () => "yes";

export const unknown: Covers = () => "unknown";

/** `yes` if one surely does, `no` if all surely don't, else `unknown` (also for none). */
export const anyOf =
  (covers: ReadonlyArray<Covers>): Covers =>
  (route) => {
    const found = covers.map((cover) => cover(route));

    if (found.includes("yes")) return "yes";

    return found.length > 0 && found.every((coverage) => coverage === "no") ? "no" : "unknown";
  };

const NEGATED: Readonly<Record<Coverage, Coverage>> = { yes: "no", no: "yes", unknown: "unknown" };

export const not =
  (covers: Covers): Covers =>
  (route) =>
    NEGATED[covers(route)];
