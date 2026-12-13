/**
 * Next.js `middleware`/`proxy` as a guard. A route is `required` only when the one active
 * middleware file and export surely run on its whole pattern and an exact AST shape refuses
 * anonymous requests there (README, "Sign-in"); anywhere else it may run, the route is `unclear`.
 */
import { posix } from "node:path";
import type { SgNode } from "@ast-grep/napi";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { exportsOf, hasKeyword, kindOf, named } from "./ast.ts";
import { clerkCovers } from "./clerk.ts";
import { configCovers, nextConfigWidens } from "./config.ts";
import { unknown, yes, type Covers } from "./coverage.ts";
import { parse, stringValue, type Guard, type SourceFile } from "./source.ts";

/** An export Next.js may run: the default one, or the one named for the file. */
interface Entry {
  readonly statement: SgNode;
  /** The expression exported, when it's `export default <it>` or `export const <name> = <it>`. */
  readonly value: SgNode | undefined;
}

/** `export { a as b }` specifiers by the name they export as. */
const clauseEntries = (statement: SgNode, wanted: ReadonlySet<string>): ReadonlyArray<Entry> =>
  statement
    .findAll({ rule: { kind: "export_specifier" } })
    .filter((specifier) =>
      wanted.has((specifier.field("alias") ?? specifier.field("name"))?.text() ?? "")
    )
    .map(() => ({ statement, value: undefined }));

/** `export const name = …` and `export function name` declarations named in `wanted`. */
const declarationEntries = (statement: SgNode, name: string): ReadonlyArray<Entry> => {
  const declaration = statement.field("declaration");

  if (kindOf(declaration) === "lexical_declaration" && declaration)
    return named(declaration)
      .filter((declarator) => declarator.field("name")?.text() === name)
      .map((declarator) => ({ statement, value: declarator.field("value") ?? undefined }));

  return declaration?.field("name")?.text() === name ? [{ statement, value: undefined }] : [];
};

/** Every export Next.js could take as the middleware in a file named `name`. */
const entriesOf = (root: SgNode, name: string): ReadonlyArray<Entry> =>
  exportsOf(root).flatMap((statement): ReadonlyArray<Entry> => {
    if (hasKeyword(statement, "default"))
      return [{ statement, value: statement.field("value") ?? undefined }];

    return [
      ...clauseEntries(statement, new Set(["default", name])),
      ...declarationEntries(statement, name),
    ];
  });

/** (b) `export { default } from "next-auth/middleware"`, exactly. */
const nextAuth = (statement: SgNode) => {
  const specifiers = statement.findAll({ rule: { kind: "export_specifier" } });

  return (
    stringValue(statement.field("source")) === "next-auth/middleware" &&
    specifiers.length === 1 &&
    specifiers[0]?.text() === "default"
  );
};

/** Where the one active export refuses anonymous requests: `unknown` if there isn't exactly one. */
const enforcedCovers = (root: SgNode, name: string): Covers => {
  const entries = entriesOf(root, name);
  const [entry] = entries;

  if (entries.length !== 1 || entry === undefined) return unknown;

  if (nextAuth(entry.statement)) return yes;

  return kindOf(entry.value) === "call_expression" && entry.value
    ? clerkCovers(root, entry.value)
    : unknown;
};

export interface Middleware {
  readonly file: string;
  readonly line: number;
  readonly covers: Covers;
}

const MIDDLEWARE = /^(src\/)?(middleware|proxy)\.(ts|js|mjs|tsx|jsx)$/;

const ROUTERS = /^(src\/)?(app|pages)\//;

/** Whether the Service's routers sit under `src/`: undefined when both or neither do. */
const routersInSrc = (relatives: ReadonlyArray<string>) => {
  const dirs = new Set<string>();

  for (const path of relatives) {
    const match = ROUTERS.exec(path);

    if (match !== null) dirs.add(match[1] ?? "");
  }

  return dirs.size === 1 ? dirs.has("src/") : undefined;
};

/** A middleware Polaris can't pin down: it may run anywhere, and nothing it does is proof. */
const ambiguous = (file: string): Middleware => ({ file, line: 1, covers: unknown });

/**
 * The middleware Next.js runs for this Service: one `middleware` or `proxy` file, beside the
 * routers (root or `src/`). Several candidates, or one in the wrong place, are ambiguous.
 */
export const middlewareOf = (
  napi: AstGrep,
  service: string,
  sources: ReadonlyArray<SourceFile>
): Middleware | undefined => {
  const relative = (path: string) => (service === "." ? path : path.slice(service.length + 1));
  const candidates = sources.filter((file) => MIDDLEWARE.test(relative(file.path)));
  const [source] = candidates;

  if (source === undefined) return undefined;
  const inSrc = routersInSrc(sources.map((file) => relative(file.path)));
  const [, dir, name = "middleware"] = MIDDLEWARE.exec(relative(source.path)) ?? [];

  if (candidates.length > 1 || inSrc === undefined || (dir === "src/") !== inSrc)
    return ambiguous(source.path);
  const root = parse(napi, source);

  // basePath and locales rewrite every matcher: where it runs is then unclear.
  const runs = nextConfigWidens(sources, relative)
    ? { covers: unknown, line: 1 }
    : configCovers(root);

  const enforced = enforcedCovers(root, name);

  return {
    file: source.path,
    line: runs.line,
    covers: (route) => {
      const where = runs.covers(route);

      if (where === "no") return "no";

      return where === "yes" && enforced(route) === "yes" ? "yes" : "unknown";
    },
  };
};

/** The guard middleware is for a route pattern: `required` only where it surely enforces. */
export const middlewareGuard = (middleware: Middleware, route: string): Guard | undefined => {
  const coverage = middleware.covers(route);

  if (coverage === "no") return undefined;

  const guard = {
    label: posix.basename(middleware.file),
    file: middleware.file,
    line: middleware.line,
  };

  return coverage === "yes"
    ? { ...guard, signIn: "required" }
    : {
        ...guard,
        signIn: "unclear",
        note: "may run here, but Polaris doesn't recognise a check that refuses anonymous requests on all of this route",
      };
};
