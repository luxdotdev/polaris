/**
 * Express and Hono: `app.get(path, ...middleware, handler)`, `app.use([path,] middleware)` for
 * the routes registered after it, and routers mounted with `use` or Hono's `route`, across files.
 */
import type { SgNode } from "@ast-grep/napi";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { guardOf, inlineGuard } from "./auth.ts";
import {
  argsOf,
  covers,
  declarationLine,
  exportsOf,
  importsOf,
  fitsPath,
  fitsPrefix,
  joinPath,
  pathBudget,
  type PathBudget,
  lineOf,
  methodCall,
  parse,
  resolveImport,
  stringValue,
  type FoundRoute,
  type Guard,
  type SourceFile,
} from "./source.ts";

const METHODS = new Set(["get", "post", "put", "patch", "delete", "del", "head", "options", "all"]);

/** The method a registration name means where it isn't the name in upper case. */
const METHOD_NAMES = new Map([
  ["all", "*"],
  ["del", "DELETE"],
]);

interface Target {
  readonly file: string;
  /** The export name in `file`, or a local router's name when `local`. */
  readonly name: string;
  readonly local: boolean;
}

type Entry =
  | { readonly kind: "route"; readonly at: number; readonly route: FoundRoute }
  | { readonly kind: "use"; readonly at: number; readonly prefix: string; readonly guard: Guard }
  | {
      readonly kind: "mount";
      readonly at: number;
      readonly prefix: string;
      readonly target: Target;
      readonly guards: ReadonlyArray<Guard>;
      /** The guard it is when the import turns out not to be a router. */
      readonly fallback?: Guard;
    };

interface Router {
  readonly app: boolean;
  readonly base: string;
  readonly entries: Array<Entry>;
}

interface RouterFile {
  readonly routers: Map<string, Router>;
  readonly exports: Map<string, string>;
}

/** The router a declaration's value creates, if it creates one. */
const routerOf = (value: string): Router | undefined => {
  const base = /\.basePath\(\s*["'`]([^"'`]+)["'`]/.exec(value)?.[1] ?? "";

  if (/^express\(\s*\)/.test(value)) return { app: true, base, entries: [] };

  if (/^(express\.)?Router\(/.test(value)) return { app: false, base, entries: [] };

  if (/^new\s+(OpenAPI)?Hono\b/.test(value)) return { app: true, base, entries: [] };

  return undefined;
};

/** The variable at the bottom of a call chain, and any `.route(path)` link on the way down. */
const receiverOf = (object: SgNode): { name: string; path: string } | undefined => {
  let node: SgNode | null = object;
  let path = "";

  while (node !== null && node.kind() === "call_expression") {
    const link = methodCall(node);

    if (link === undefined) return undefined;
    const args = argsOf(node);

    if (link.property === "route" && args.length === 1) path = stringValue(args[0]) ?? path;
    node = link.object;
  }

  return node?.kind() === "identifier" ? { name: node.text(), path } : undefined;
};

/** Middleware expressions, with arrays flattened. */
const middlewareOf = (nodes: ReadonlyArray<SgNode>): ReadonlyArray<SgNode> =>
  nodes.flatMap((node) =>
    node.kind() === "array" ? node.children().filter((child) => child.isNamed()) : [node]
  );

interface FileContext {
  readonly file: SourceFile;
  readonly root: SgNode;
  readonly imports: ReturnType<typeof importsOf>;
  readonly routers: Map<string, Router>;
  readonly files: ReadonlySet<string>;
}

const guardsOf = (context: FileContext, nodes: ReadonlyArray<SgNode>) =>
  middlewareOf(nodes).flatMap((node) => {
    const guard = guardOf(node.text(), context.file.path, lineOf(node));

    return guard === undefined ? [] : [guard];
  });

/** The handler's line and what its body checks: inline functions and same-file declarations. */
const handlerOf = (context: FileContext, handler: SgNode | undefined, fallback: number) => {
  if (handler === undefined) return { line: fallback };

  if (handler.kind() === "identifier") {
    const line = declarationLine(context.root, handler.text());

    if (line === undefined) return { line: fallback };

    const body = context.file.text
      .split("\n")
      .slice(line - 1, line + 60)
      .join("\n");

    return { line, inline: inlineGuard(body, context.file.path, line) };
  }

  const line = lineOf(handler);

  return { line, inline: inlineGuard(handler.text(), context.file.path, line) };
};

const routeEntry = (
  context: FileContext,
  call: SgNode,
  method: string,
  link: { path: string }
): Entry | undefined => {
  const args = argsOf(call);
  const given = stringValue(args[0]);

  if (given === undefined && link.path === "") return undefined;

  // Express's `app.get("setting")` reads a setting; a route has a handler after its path.
  if (given !== undefined && args.length < 2) return undefined;
  const rest = given === undefined ? args : args.slice(1);
  const handler = handlerOf(context, rest.at(-1), lineOf(call));

  return {
    kind: "route",
    at: call.range().start.index,
    route: {
      method: METHOD_NAMES.get(method) ?? method.toUpperCase(),
      path: joinPath(link.path, given ?? ""),
      guards: guardsOf(context, rest.slice(0, -1)),
      file: context.file.path,
      line: handler.line,
      ...(handler.inline === undefined ? undefined : { inline: handler.inline }),
    },
  };
};

/** A mount target: a router in this file, or an import that resolves to a file in the Service. */
const targetOf = (context: FileContext, node: SgNode): Target | undefined => {
  if (node.kind() !== "identifier") return undefined;
  const name = node.text();

  if (context.routers.has(name)) return { file: context.file.path, name, local: true };
  const imported = context.imports.get(name);

  if (imported === undefined) return undefined;
  const file = resolveImport(context.file.path, imported.specifier, context.files);

  return file === undefined ? undefined : { file, name: imported.name, local: false };
};

const fallbackOf = (context: FileContext, node: SgNode) => {
  const guard = guardOf(node.text(), context.file.path, lineOf(node));

  return guard === undefined ? undefined : { fallback: guard };
};

const useEntries = (context: FileContext, call: SgNode, hono: boolean): ReadonlyArray<Entry> => {
  const args = argsOf(call);
  const prefix = stringValue(args[0]);
  const rest = prefix === undefined ? args : args.slice(1);
  const at = call.range().start.index;

  const mounts = rest.flatMap((node) => {
    const target = targetOf(context, node);

    return target === undefined ? [] : [{ node, target }];
  });

  if (!hono && mounts.length > 0)
    return mounts.map(({ node, target }) => ({
      kind: "mount" as const,
      at,
      prefix: prefix ?? "",
      target,
      ...fallbackOf(context, node),
      guards: guardsOf(
        context,
        rest.filter((node) => !mounts.some((mount) => mount.node === node))
      ),
    }));

  return guardsOf(context, rest).map((guard) => ({
    kind: "use" as const,
    at,
    prefix: prefix ?? "",
    guard,
  }));
};

const honoMount = (context: FileContext, call: SgNode): Entry | undefined => {
  const [path, router] = argsOf(call);
  const prefix = stringValue(path);
  const target = router === undefined ? undefined : targetOf(context, router);

  if (prefix === undefined || target === undefined) return undefined;

  return { kind: "mount", at: call.range().start.index, prefix, target, guards: [] };
};

const registered = (context: FileContext, call: SgNode, hono: boolean): ReadonlyArray<Entry> => {
  const link = methodCall(call);
  const receiver = link === undefined ? undefined : receiverOf(link.object);

  if (link === undefined || receiver === undefined) return [];
  const router = context.routers.get(receiver.name);

  if (router === undefined) return [];
  const entries = entriesOf(context, call, hono, link.property, receiver);
  router.entries.push(...entries);

  return entries;
};

const entriesOf = (
  context: FileContext,
  call: SgNode,
  hono: boolean,
  property: string,
  receiver: { path: string }
): ReadonlyArray<Entry> => {
  if (METHODS.has(property)) {
    const entry = routeEntry(context, call, property, receiver);

    return entry === undefined ? [] : [entry];
  }

  if (property === "use") return useEntries(context, call, hono);

  if (property === "route" && argsOf(call).length === 2) {
    const entry = honoMount(context, call);

    return entry === undefined ? [] : [entry];
  }

  return [];
};

/** One file's routers and what each registers, in source order. */
const analyse = (napi: AstGrep, file: SourceFile, files: ReadonlySet<string>): RouterFile => {
  const root = parse(napi, file);
  const routers = new Map<string, Router>();

  for (const declarator of root.findAll({ rule: { kind: "variable_declarator" } })) {
    const name = declarator.field("name")?.text();
    const router = routerOf(declarator.field("value")?.text() ?? "");

    if (name !== undefined && router !== undefined) routers.set(name, router);
  }

  const context: FileContext = { file, root, imports: importsOf(root), routers, files };
  const hono = /\bHono\b/.test(file.text);

  if (routers.size > 0)
    for (const call of root.findAll({ rule: { kind: "call_expression" } }))
      registered(context, call, hono);

  for (const router of routers.values()) router.entries.sort((a, b) => a.at - b.at);

  return { routers, exports: exportsOf(root) };
};

const key = (file: string, name: string) => `${file}#${name}`;

/**
 * Entries a walk may visit for one Service. A router mounted twice per level doubles each level,
 * so the walk stops when this runs out rather than after it has built every route.
 */
export const MAX_CHAIN_STEPS = 5_000;

/** The walk's shared allowance; `truncated` once it ran out. */
export interface ChainBudget {
  steps: number;
  truncated: boolean;
}

const spend = (budget: ChainBudget) => {
  if (budget.steps <= 0) {
    budget.truncated = true;

    return false;
  }

  budget.steps -= 1;

  return true;
};

interface Walk {
  readonly routers: ReadonlyMap<string, Router>;
  readonly analysed: ReadonlyMap<string, RouterFile>;
  readonly budget: ChainBudget;
  readonly paths: PathBudget;
  readonly seen: Set<string>;
  readonly found: Array<FoundRoute>;
}

/** The router a mount reaches: a local name, or an export of another analysed file. */
const resolveTarget = (analysed: ReadonlyMap<string, RouterFile>, target: Target) => {
  const name = target.local ? target.name : analysed.get(target.file)?.exports.get(target.name);

  return name === undefined ? undefined : key(target.file, name);
};

/** One router being walked: where it's mounted, what it inherits, and the scopes seen so far. */
interface Visit {
  readonly state: Walk;
  readonly base: string;
  readonly inherited: ReadonlyArray<Guard>;
  readonly active: Array<{ prefix: string; guard: Guard }>;
}

const scoped = (visit: Visit, path: string) =>
  visit.active.flatMap((use) => (covers(use.prefix, path) ? [use.guard] : []));

const addRoute = (visit: Visit, entry: Extract<Entry, { kind: "route" }>) => {
  if (!fitsPath(visit.state.paths, visit.base.length + entry.route.path.length + 2)) return;

  visit.state.found.push({
    ...entry.route,
    path: joinPath(visit.base, entry.route.path),
    guards: [...visit.inherited, ...scoped(visit, entry.route.path), ...entry.route.guards],
  });
};

const mount = (visit: Visit, entry: Extract<Entry, { kind: "mount" }>) => {
  const { state, base } = visit;
  const target = resolveTarget(state.analysed, entry.target);
  const guards = [...visit.inherited, ...scoped(visit, entry.prefix || "/"), ...entry.guards];

  if (target === undefined || !state.routers.has(target)) {
    if (entry.fallback !== undefined)
      visit.active.push({ prefix: entry.prefix, guard: entry.fallback });

    return;
  }

  if (fitsPrefix(state.paths, base.length + entry.prefix.length + 2))
    walk(state, target, joinPath(base, entry.prefix), guards);
};

/** Every route reachable from `router`, with the guards in force where it was registered. */
const walk = (state: Walk, at: string, prefix: string, inherited: ReadonlyArray<Guard>) => {
  const router = state.routers.get(at);

  if (router === undefined || state.seen.has(at)) return;

  if (!fitsPrefix(state.paths, prefix.length + router.base.length + 2)) return;
  state.seen.add(at);
  const visit: Visit = { state, base: joinPath(prefix, router.base), inherited, active: [] };

  for (const entry of router.entries) {
    if (!spend(state.budget)) break;

    if (entry.kind === "use") visit.active.push({ prefix: entry.prefix, guard: entry.guard });

    if (entry.kind === "route") addRoute(visit, entry);

    if (entry.kind === "mount") mount(visit, entry);
  }

  state.seen.delete(at);
};

export interface ChainRoutes {
  readonly routes: ReadonlyArray<FoundRoute>;
  /** The walk ran out of steps, so some routes weren't reached. */
  readonly truncated: boolean;
}

/** Express and Hono routes in a Service's files, from each app no other router mounts. */
export const chainRoutes = (
  napi: AstGrep,
  sources: ReadonlyArray<SourceFile>,
  paths: PathBudget = pathBudget(),
  steps = MAX_CHAIN_STEPS
): ChainRoutes => {
  const files = new Set(sources.map((source) => source.path));
  const analysed = new Map<string, RouterFile>();

  for (const source of sources)
    if (/\b(express|hono|Hono|Router)\b/.test(source.text))
      analysed.set(source.path, analyse(napi, source, files));

  const routers = new Map<string, Router>();

  for (const [file, { routers: local }] of analysed)
    for (const [name, router] of local) routers.set(key(file, name), router);

  const mounted = new Set(
    [...routers.values()].flatMap((router) =>
      router.entries.flatMap((entry) =>
        entry.kind === "mount" ? (resolveTarget(analysed, entry.target) ?? []) : []
      )
    )
  );

  const unmounted = [...routers].filter(([at]) => !mounted.has(at));
  const apps = unmounted.filter(([, router]) => router.app);

  const state: Walk = {
    routers,
    analysed,
    budget: { steps, truncated: false },
    paths,
    seen: new Set(),
    found: [],
  };

  for (const [at] of apps.length > 0 ? apps : unmounted) walk(state, at, "", []);

  return { routes: state.found, truncated: state.budget.truncated };
};
