/**
 * `export const config = { matcher }`: where Next.js runs the middleware. Only plain keys are
 * read; a computed, shorthand, spread or duplicate key makes it `unknown`.
 */
import type { SgNode } from "@ast-grep/napi";
import { exportsOf, kindOf, named } from "./ast.ts";
import { anyOf, routeCoverage, unknown, yes, type Covers } from "./coverage.ts";
import { lineOf, stringValue } from "./source.ts";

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

const literalCovers = (node: SgNode | undefined): Covers => {
  const value = kindOf(node) === "string" ? stringValue(node) : undefined;

  return value === undefined ? unknown : routeCoverage(value);
};

/** `{ source, has, missing }`: only `source` is a path; a condition can only make it unclear. */
const objectCovers = (object: SgNode): Covers => {
  const values = plainObject(object);

  if (values === undefined) return unknown;
  const source = literalCovers(values.get("source"));

  return values.has("has") || values.has("missing")
    ? (route) => (source(route) === "no" ? "no" : "unknown")
    : source;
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
