/**
 * Next.js: App Router `route` handlers and pages, Pages Router pages and API routes, and the
 * root `middleware` (or `proxy`) with its `config.matcher`, which guards the paths it matches.
 */
import { posix } from "node:path";
import type { SgNode } from "@ast-grep/napi";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { inlineGuard } from "./auth.ts";
import { pathMatcher, type Coverage } from "./matcher.ts";
import {
  argsOf,
  lineOf,
  parse,
  stringValue,
  type FoundRoute,
  type Guard,
  type SourceFile,
} from "./source.ts";

const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

const SPECIAL_PAGES = new Set(["_app", "_document", "_error", "404", "500"]);

/** A middleware that guards: redirects anonymous visitors, answers 401, or calls an auth library. */
const GUARDS =
  /clerkMiddleware|withAuth|NextAuth|\bauth\(|\bauth\b\s+as\s+middleware|getToken|\.protect\(|redirectToSignIn|status:\s*40[13]|redirect\([^)]*(login|sign-?in|signin|auth)/i;

/** The URL path a file under the router directory serves, or undefined for one it doesn't. */
const appPath = (relative: string) => {
  const segments = posix
    .dirname(relative)
    .split("/")
    .filter((segment) => segment !== "." && !/^\(.*\)$/.test(segment) && !segment.startsWith("@"));

  return `/${segments.join("/")}`;
};

const pagesPath = (relative: string) => {
  const stem = relative.replace(/\.[^.]+$/, "");
  const path = stem.replace(/(^|\/)index$/, "");

  return `/${path}`.replace(/\/$/, "") || "/";
};

/** The directory a router lives in for this Service: `app`, `src/app`, `pages` or `src/pages`. */
const under = (service: string, file: string, folder: string) => {
  for (const base of [folder, `src/${folder}`]) {
    const dir = service === "." ? base : `${service}/${base}`;

    if (file.startsWith(`${dir}/`)) return file.slice(dir.length + 1);
  }

  return undefined;
};

/** `export function GET`, `export async function POST`, `export const GET =`. */
const exportedMethods = (root: SgNode) =>
  root.findAll({ rule: { kind: "export_statement" } }).flatMap((statement) => {
    const declaration = statement.field("declaration");

    const names =
      declaration?.kind() === "function_declaration"
        ? [declaration.field("name")?.text()]
        : (declaration
            ?.findAll({ rule: { kind: "variable_declarator" } })
            .map((declarator) => declarator.field("name")?.text()) ?? []);

    return names
      .filter((name): name is string => name !== undefined && HTTP_METHODS.has(name))
      .map((name) => ({ name, node: statement }));
  });

const defaultExportLine = (root: SgNode) => {
  const statement = root.find({ rule: { kind: "export_statement", regex: "^export\\s+default" } });

  return statement === null ? 1 : lineOf(statement);
};

const inline = (node: SgNode, file: string) => inlineGuard(node.text(), file, lineOf(node));

const appRoutes = (
  napi: AstGrep,
  source: SourceFile,
  relative: string
): ReadonlyArray<FoundRoute> => {
  const name = posix.basename(relative).replace(/\.[^.]+$/, "");
  const path = appPath(relative);
  const root = parse(napi, source);

  if (name === "route")
    return exportedMethods(root).map(({ name: method, node }) => {
      const guard = inline(node, source.path);

      return {
        method,
        path,
        guards: [],
        file: source.path,
        line: lineOf(node),
        ...(guard === undefined ? undefined : { inline: guard }),
      };
    });

  if (name !== "page") return [];
  const guard = inlineGuard(source.text, source.path, defaultExportLine(root));

  return [
    {
      method: "GET",
      path,
      guards: [],
      file: source.path,
      line: defaultExportLine(root),
      ...(guard === undefined ? undefined : { inline: guard }),
    },
  ];
};

const pagesRoutes = (
  napi: AstGrep,
  source: SourceFile,
  relative: string
): ReadonlyArray<FoundRoute> => {
  if (SPECIAL_PAGES.has(posix.basename(relative).replace(/\.[^.]+$/, ""))) return [];
  const line = defaultExportLine(parse(napi, source));
  const guard = inlineGuard(source.text, source.path, line);

  return [
    {
      method: relative.startsWith("api/") ? "*" : "GET",
      path: pagesPath(relative),
      guards: [],
      file: source.path,
      line,
      ...(guard === undefined ? undefined : { inline: guard }),
    },
  ];
};

type Covers = (path: string) => Coverage;

const unknown: Covers = () => "unknown";

/** Some cover it: `yes` if one surely does, `no` if none can, else `unknown`. */
const anyOf = (covers: ReadonlyArray<Covers>) => (path: string) => {
  const found = covers.map((cover) => cover(path));

  if (found.includes("yes")) return "yes";

  return found.every((coverage) => coverage === "no") ? "no" : "unknown";
};

/** All cover it: `no` if one surely doesn't, `yes` if all surely do, else `unknown`. */
const allOf = (covers: ReadonlyArray<Covers>) => (path: string) => {
  const found = covers.map((cover) => cover(path));

  if (found.includes("no")) return "no";

  return found.every((coverage) => coverage === "yes") ? "yes" : "unknown";
};

const NEGATED: Readonly<Record<Coverage, Coverage>> = { yes: "no", no: "yes", unknown: "unknown" };

/** A string literal's value with its escapes read, as the runtime sees it. */
const literal = (node: SgNode | null | undefined) => stringValue(node)?.replace(/\\(.)/g, "$1");

const literalCovers = (node: SgNode | null | undefined): Covers => {
  const value = literal(node);

  return value === undefined ? unknown : pathMatcher(value);
};

const pairValue = (object: SgNode, key: string) =>
  object
    .children()
    .find(
      (child) => child.kind() === "pair" && child.field("key")?.text().replace(/["']/g, "") === key
    )
    ?.field("value") ?? undefined;

/** `{ source, has, missing }`: only `source` is a path; a condition can only make it unclear. */
const objectCovers = (object: SgNode): Covers => {
  const source = literalCovers(pairValue(object, "source"));

  const conditional =
    pairValue(object, "has") !== undefined || pairValue(object, "missing") !== undefined;

  return conditional ? (path) => (source(path) === "no" ? "no" : "unknown") : source;
};

const entryCovers = (node: SgNode): Covers =>
  node.kind() === "object" ? objectCovers(node) : literalCovers(node);

/** `config.matcher`: a path, a list of paths and `{ source }` objects, or anything else unknown. */
const configCovers = (value: SgNode | null | undefined): Covers => {
  if (value === null || value === undefined) return () => "yes";

  if (value.kind() !== "array") return entryCovers(value);

  return anyOf(
    value
      .children()
      .filter((child) => child.isNamed())
      .map(entryCovers)
  );
};

/** `createRouteMatcher([...])`: covers the listed paths, or the rest when it's the public list. */
const routeMatchers = (root: SgNode): ReadonlyArray<Covers> =>
  root
    .findAll({ rule: { kind: "variable_declarator", regex: "createRouteMatcher" } })
    .map((declarator) => {
      const call = declarator.find({
        rule: { kind: "call_expression", regex: "^createRouteMatcher" },
      });

      const [list] = call === null ? [] : argsOf(call);

      const listed =
        list?.kind() === "array"
          ? anyOf(
              list
                .children()
                .filter((child) => child.isNamed())
                .map(literalCovers)
            )
          : unknown;

      return /public/i.test(declarator.field("name")?.text() ?? "")
        ? (path: string) => NEGATED[listed(path)]
        : listed;
    });

interface Middleware {
  readonly file: string;
  readonly line: number;
  readonly covers: Covers;
}

const MIDDLEWARE = /^(src\/)?(middleware|proxy)\.(ts|js|mjs|tsx)$/;

const middlewareOf = (
  napi: AstGrep,
  service: string,
  sources: ReadonlyArray<SourceFile>
): Middleware | undefined => {
  const source = sources.find((file) =>
    MIDDLEWARE.test(service === "." ? file.path : file.path.slice(service.length + 1))
  );

  if (source === undefined || !GUARDS.test(source.text)) return undefined;
  const root = parse(napi, source);
  const config = root.find({ rule: { kind: "pair", has: { field: "key", regex: "^matcher$" } } });

  return {
    file: source.path,
    line: config === null ? 1 : lineOf(config),
    covers: allOf([configCovers(config?.field("value")), ...routeMatchers(root)]),
  };
};

/** The guard middleware is for a path: `required` only where it surely covers it. */
const middlewareGuard = (middleware: Middleware, path: string): Guard | undefined => {
  const coverage = middleware.covers(path);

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
        note: "may run here: its matcher is conditional or uses syntax Polaris can't read exactly",
      };
};

/** The path a probe or matcher sees: `[id]` and `[...slug]` filled with a sample segment. */
const concrete = (path: string) => path.replace(/\[\[?\.{0,3}[^\]]+\]\]?/g, "1");

export const nextRoutes = (
  napi: AstGrep,
  service: string,
  sources: ReadonlyArray<SourceFile>
): ReadonlyArray<FoundRoute> => {
  const middleware = middlewareOf(napi, service, sources);

  const found = sources.flatMap((source) => {
    const app = under(service, source.path, "app");

    if (app !== undefined) return appRoutes(napi, source, app);
    const pages = under(service, source.path, "pages");

    return pages === undefined ? [] : pagesRoutes(napi, source, pages);
  });

  if (middleware === undefined) return found;

  return found.map((route) => {
    const guard = middlewareGuard(middleware, concrete(route.path));

    return guard === undefined ? route : { ...route, guards: [...route.guards, guard] };
  });
};
