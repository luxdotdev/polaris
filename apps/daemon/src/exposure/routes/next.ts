/**
 * Next.js: App Router `route` handlers and pages, Pages Router pages and API routes, and the
 * root `middleware` (or `proxy`), which guards the routes it surely refuses anonymous requests on.
 */
import { posix } from "node:path";
import type { SgNode } from "@ast-grep/napi";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { inlineGuard } from "./auth.ts";
import { middlewareGuard, middlewareOf } from "./middleware.ts";
import {
  fitsPath,
  lineOf,
  parse,
  type FoundRoute,
  type PathBudget,
  type SourceFile,
} from "./source.ts";

const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

const SPECIAL_PAGES = new Set(["_app", "_document", "_error", "404", "500"]);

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

export const nextRoutes = (
  napi: AstGrep,
  service: string,
  sources: ReadonlyArray<SourceFile>,
  paths: PathBudget
): ReadonlyArray<FoundRoute> => {
  const middleware = middlewareOf(napi, service, sources);

  const found = sources
    .flatMap((source) => {
      const app = under(service, source.path, "app");

      if (app !== undefined) return appRoutes(napi, source, app);
      const pages = under(service, source.path, "pages");

      return pages === undefined ? [] : pagesRoutes(napi, source, pages);
    })
    .filter((route) => fitsPath(paths, route.path.length));

  if (middleware === undefined) return found;

  return found.map((route) => {
    const guard = middlewareGuard(middleware, route.path);

    return guard === undefined ? route : { ...route, guards: [...route.guards, guard] };
  });
};
