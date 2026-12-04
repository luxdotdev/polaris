/**
 * Next.js: App Router `route` handlers and pages, Pages Router pages and API routes, and the
 * root `middleware` (or `proxy`) with its `config.matcher`, which guards the paths it matches.
 */
import { posix } from "node:path";
import type { SgNode } from "@ast-grep/napi";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { inlineGuard } from "./auth.ts";
import {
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

/** A matcher in path-to-regexp form as a RegExp: `:p*` any rest, `:p` one segment. */
const matcherRegExp = (matcher: string) => {
  const pattern = matcher
    .replace(/\/:[\w]+\*/g, "(?:/.*)?")
    .replace(/\/:[\w]+\+/g, "(?:/.+)")
    .replace(/:[\w]+/g, "[^/]+");

  try {
    return new RegExp(`^${pattern}$`);
  } catch {
    return new RegExp(`^${matcher.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
  }
};

/** `createRouteMatcher([...])` lists: the protected ones, or the public ones when named so. */
const routeMatchers = (root: SgNode) =>
  root
    .findAll({ rule: { kind: "variable_declarator", regex: "createRouteMatcher" } })
    .map((declarator) => ({
      public: /public/i.test(declarator.field("name")?.text() ?? ""),
      patterns: declarator
        .findAll({ rule: { kind: "string" } })
        .flatMap((node) => stringValue(node) ?? [])
        .map((pattern) => matcherRegExp(pattern.replace(/\(\.\*\)$/, "/:rest*"))),
    }));

interface Middleware {
  readonly guard: Guard;
  readonly matches: (path: string) => boolean;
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

  const matchers = (config?.findAll({ rule: { kind: "string" } }) ?? []).flatMap(
    (node) => stringValue(node) ?? []
  );

  const scoped = matchers.map(matcherRegExp);
  const lists = routeMatchers(root);

  const listed = (path: string) =>
    lists.every((list) => list.patterns.some((pattern) => pattern.test(path)) !== list.public);

  return {
    guard: {
      signIn: "required",
      label: posix.basename(source.path),
      file: source.path,
      line: config === null ? 1 : lineOf(config),
    },
    matches: (path) =>
      (scoped.length === 0 || scoped.some((pattern) => pattern.test(path))) && listed(path),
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

  return found.map((route) =>
    middleware.matches(concrete(route.path))
      ? { ...route, guards: [...route.guards, middleware.guard] }
      : route
  );
};
