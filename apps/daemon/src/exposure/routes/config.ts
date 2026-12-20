/**
 * `export const config = { matcher }`: where Next.js runs the middleware. Only plain keys are
 * read; a computed, shorthand, spread or duplicate key makes it `unknown`. Next.js validates each
 * source and widens it (transport forms, `basePath`, locales); see the README's Limits.
 */
import type { SgNode } from "@ast-grep/napi";
import { exportsOf, kindOf, named } from "./ast.ts";
import { anyOf, routeCoverage, unknown, yes, type Covers } from "./coverage.ts";
import { lineOf, stringValue, type SourceFile } from "./source.ts";

/** A pair's key as written, when it's a plain name or string literal. */
const keyOf = (pair: SgNode) => {
  const key = pair.field("key");

  if (kindOf(key) === "property_identifier") return key?.text();

  return kindOf(key) === "string" ? stringValue(key) : undefined;
};

/** An object literal's values by key, or undefined when any key isn't plain or repeats. */
const plainObject = (object: SgNode): ReadonlyMap<string, SgNode> | undefined => {
  const values = new Map<string, SgNode>();

  for (const entry of named(object)) {
    const key = kindOf(entry) === "pair" ? keyOf(entry) : undefined;
    const value = entry.field("value");

    if (key === undefined || value === null || values.has(key)) return undefined;
    values.set(key, value);
  }

  return values;
};

/** Next.js refuses a source that doesn't start with `/` or is longer than this. */
const MAX_SOURCE_LENGTH = 4096;

/** Transport forms of a page (data routes, RSC payloads) that a `no` would miss. */
const TRANSPORT_SUFFIX = /\.(json|rsc)$|\.segments(\/|$)/;

/** The root matcher also runs on `/index` and its transport forms. */
const ROOT_FORMS = ["/index", "/index.json", "/index.rsc"];

/**
 * One matcher source as Next.js compiles it: validated, and widened with an optional
 * `/_next/data/<build>` prefix and transport suffixes. A `no` the widening could reach is `unknown`.
 */
export const sourceCovers = (source: string): Covers => {
  if (!source.startsWith("/") || source.length > MAX_SOURCE_LENGTH) return unknown;
  const bare = routeCoverage(source);
  const root = source === "/" ? anyOf(ROOT_FORMS.map(routeCoverage)) : undefined;

  return (route) => {
    const answer = bare(route);

    if (answer !== "no") return answer;
    const last = route.split("/").at(-1) ?? "";

    if (route.startsWith("/_next/") || TRANSPORT_SUFFIX.test(last)) return "unknown";

    return root === undefined || root(route) === "no" ? "no" : "unknown";
  };
};

const literalCovers = (node: SgNode | undefined): Covers => {
  const value = kindOf(node) === "string" ? stringValue(node) : undefined;

  return value === undefined ? unknown : sourceCovers(value);
};

const MATCHER_KEYS = new Set(["source", "has", "missing", "locale"]);

/** `{ source, has, missing, locale }`: only `source` is a path; the rest can only make it unclear. */
const objectCovers = (object: SgNode): Covers => {
  const values = plainObject(object);

  if (values === undefined || [...values.keys()].some((key) => !MATCHER_KEYS.has(key)))
    return unknown;
  const source = literalCovers(values.get("source"));

  return values.size > 1 ? (route) => (source(route) === "no" ? "no" : "unknown") : source;
};

const entryCovers = (node: SgNode): Covers =>
  kindOf(node) === "object" ? objectCovers(node) : literalCovers(node);

/** Where the middleware runs at all, and the line that says so. */
export interface Runs {
  readonly covers: Covers;
  readonly line: number;
}

/** `export const config = <value>` at the top level. */
const exportedConfig = (root: SgNode) =>
  exportsOf(root).flatMap((statement) => {
    const declaration = statement.field("declaration");

    return kindOf(declaration) === "lexical_declaration" && declaration
      ? named(declaration).flatMap((declarator) =>
          declarator.field("name")?.text() === "config"
            ? [declarator.field("value") ?? declarator]
            : []
        )
      : [];
  });

export const configCovers = (root: SgNode): Runs => {
  const [config] = exportedConfig(root);

  if (config === undefined) return { covers: yes, line: 1 };
  const values = kindOf(config) === "object" ? plainObject(config) : undefined;

  if (values === undefined) return { covers: unknown, line: lineOf(config) };
  const matcher = values.get("matcher");

  if (matcher === undefined) return { covers: yes, line: lineOf(config) };

  return {
    covers:
      kindOf(matcher) === "array" ? anyOf(named(matcher).map(entryCovers)) : entryCovers(matcher),
    line: lineOf(matcher),
  };
};

const NEXT_CONFIG = /^next\.config\.(js|cjs|mjs|ts|cts|mts)$/;

/** A `basePath` or `i18n` in the Service's `next.config`: Next.js then prefixes every matcher. */
export const nextConfigWidens = (
  sources: ReadonlyArray<SourceFile>,
  relative: (path: string) => string
) =>
  sources.some(
    (file) => NEXT_CONFIG.test(relative(file.path)) && /\b(basePath|i18n)\b/.test(file.text)
  );
