/**
 * Effect HttpApi: `HttpApiEndpoint.get(name, path)` endpoints, the `.prefix` and `.middleware`
 * links of their endpoint, group and API chains (each applies only to what was added before it),
 * and the `handlers.handle(name, ...)` that serves each one.
 */
import type { SgNode } from "@ast-grep/napi";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { guardOf, inlineGuard } from "./auth.ts";
import {
  argsOf,
  fitsPath,
  joinPath,
  lineOf,
  methodCall,
  parse,
  stringValue,
  type FoundRoute,
  type Guard,
  type PathBudget,
  type SourceFile,
} from "./source.ts";

const METHODS = new Map([
  ["get", "GET"],
  ["post", "POST"],
  ["put", "PUT"],
  ["patch", "PATCH"],
  ["del", "DELETE"],
  ["delete", "DELETE"],
  ["head", "HEAD"],
  ["options", "OPTIONS"],
]);

/** Links applied after `node` along its chain: `.prefix(p)`, `.middleware(M)`, and where `.add` took it. */
const linksAbove = (node: SgNode) => {
  const links: Array<{ property: string; args: ReadonlyArray<SgNode> }> = [];
  let current = node;

  for (;;) {
    const member = current.parent();
    const call = member?.parent();

    if (member?.kind() !== "member_expression" || call?.kind() !== "call_expression") break;

    if (member.field("object")?.id() !== current.id()) break;
    links.push({ property: member.field("property")?.text() ?? "", args: argsOf(call) });
    current = call;
  }

  return { links, top: current };
};

interface Scope {
  readonly prefix: string;
  readonly middleware: ReadonlyArray<SgNode>;
}

/** What links after an `.add(...)` apply to what it added. */
const scopeOf = (
  links: ReadonlyArray<{ property: string; args: ReadonlyArray<SgNode> }>
): Scope => {
  let prefix = "";
  const middleware: Array<SgNode> = [];

  for (const link of links) {
    if (link.property === "prefix") prefix = joinPath(stringValue(link.args[0]) ?? "", prefix);

    if (link.property === "middleware" && link.args[0] !== undefined) middleware.push(link.args[0]);
  }

  return { prefix: prefix === "/" ? "" : prefix, middleware };
};

/** Where an expression is added: the `.add(...)` call it's an argument of, then that chain's links. */
const addedTo = (top: SgNode) => {
  const args = top.parent();
  const call = args?.parent();

  if (args?.kind() !== "arguments" || call?.kind() !== "call_expression") return undefined;
  const link = methodCall(call);

  return link?.property === "add" ? linksAbove(call) : undefined;
};

/** The declared name an expression is bound to: `const Users = HttpApiGroup.make(...)...`. */
const boundName = (top: SgNode) =>
  top.parent()?.kind() === "variable_declarator" ? top.parent()?.field("name")?.text() : undefined;

/** Scope entries one Service's Effect chains may expand to; past it the Service is incomplete. */
export const MAX_EFFECT_STEPS = 5_000;

/** One file's identifiers by name, the memo of expansions, and the Service's shared budget. */
interface Expansion {
  readonly uses: ReadonlyMap<string, ReadonlyArray<SgNode>>;
  readonly memo: Map<string, ReadonlyArray<Scope>>;
  readonly budget: Budget;
}

export interface Budget {
  left: number;
  exhausted: boolean;
}

const identifierUses = (root: SgNode) => {
  const uses = new Map<string, Array<SgNode>>();

  for (const node of root.findAll({ rule: { kind: "identifier" } })) {
    const list = uses.get(node.text()) ?? [];
    list.push(node);
    uses.set(node.text(), list);
  }

  return uses;
};

/** Takes `cost` from the budget, or marks it exhausted and refuses. */
const spend = (budget: Budget, cost: number) => {
  if (budget.left < cost) {
    budget.exhausted = true;

    return false;
  }

  budget.left -= cost;

  return true;
};

/** Scopes from the API and group chains a named group or endpoint is added into, outermost last. */
const outerScopes = (
  expansion: Expansion,
  name: string | undefined,
  depth = 0
): ReadonlyArray<Scope> => {
  if (name === undefined || depth > 3) return [];
  const key = `${depth}:${name}`;
  const known = expansion.memo.get(key);

  if (known !== undefined) return known;
  const scopes: Array<Scope> = [];

  for (const use of expansion.uses.get(name) ?? []) {
    const added = addedTo(use);

    if (added === undefined) continue;
    const outer = outerScopes(expansion, boundName(added.top), depth + 1);

    if (!spend(expansion.budget, 1 + outer.length)) break;
    scopes.push(scopeOf(added.links), ...outer);
  }

  expansion.memo.set(key, scopes);

  return scopes;
};

/** Middleware classes declared with a `security` scheme: they check credentials. */
const securityMiddleware = (root: SgNode) =>
  new Set(
    root
      .findAll({ rule: { kind: "class_declaration", regex: "HttpApiMiddleware" } })
      .filter((node) => /\bsecurity\s*:/.test(node.text()))
      .flatMap((node) => node.field("name")?.text() ?? [])
  );

const guardsFor = (
  middleware: ReadonlyArray<SgNode>,
  security: ReadonlySet<string>,
  file: string
): ReadonlyArray<Guard> =>
  middleware.flatMap((node) => {
    const name = node.text();

    if (security.has(name))
      return [
        {
          signIn: "unclear" as const,
          label: name,
          file,
          line: lineOf(node),
          note: "declares a security scheme; Polaris doesn't read whether it refuses anonymous requests",
        },
      ];
    const guard = guardOf(name, file, lineOf(node));

    return guard === undefined ? [] : [guard];
  });

/** `handlers.handle("name", ...)` across the Service: each endpoint's handler and its body. */
const handlersOf = (napi: AstGrep, sources: ReadonlyArray<SourceFile>) => {
  const handlers = new Map<string, { file: string; node: SgNode }>();

  for (const source of sources) {
    if (!source.text.includes(".handle(")) continue;

    for (const call of parse(napi, source).findAll({ rule: { kind: "call_expression" } })) {
      const first = argsOf(call)[0];
      const name = methodCall(call)?.property === "handle" ? stringValue(first) : undefined;

      if (first !== undefined && name !== undefined && !handlers.has(name))
        handlers.set(name, { file: source.path, node: first.parent() ?? call });
    }
  }

  return handlers;
};

const endpointsIn = (
  source: SourceFile,
  root: SgNode,
  handlers: ReturnType<typeof handlersOf>,
  budget: Budget,
  paths: PathBudget
): ReadonlyArray<FoundRoute> => {
  const security = securityMiddleware(root);
  const expansion: Expansion = { uses: identifierUses(root), memo: new Map(), budget };

  return root
    .findAll({ rule: { kind: "call_expression", regex: "^HttpApiEndpoint\\." } })
    .flatMap((call) => {
      const link = methodCall(call);

      const method =
        link?.object.text() === "HttpApiEndpoint" ? METHODS.get(link.property) : undefined;

      const [id, path] = argsOf(call).map((node) => stringValue(node));

      if (method === undefined || id === undefined || path === undefined) return [];
      const own = linksAbove(call);
      const added = addedTo(own.top);

      const scopes = [
        scopeOf(own.links),
        ...(added === undefined
          ? outerScopes(expansion, boundName(own.top))
          : [scopeOf(added.links), ...outerScopes(expansion, boundName(added.top))]),
      ];

      const length = scopes.reduce(
        (total, scope) => total + scope.prefix.length + 1,
        path.length + 1
      );

      if (!fitsPath(paths, length)) return [];
      const handler = handlers.get(id);

      const inline =
        handler === undefined
          ? undefined
          : inlineGuard(handler.node.text(), handler.file, lineOf(handler.node));

      return [
        {
          method,
          path: scopes.reduce((full, scope) => joinPath(scope.prefix, full), path),
          guards: guardsFor(
            scopes.flatMap((scope) => scope.middleware),
            security,
            source.path
          ),
          file: handler?.file ?? source.path,
          line: handler === undefined ? lineOf(call) : lineOf(handler.node),
          ...(inline === undefined ? undefined : { inline }),
        },
      ];
    });
};

/** The Service's Effect endpoints; `truncated` when chain expansion ran out of budget. */
export const effectRoutes = (
  napi: AstGrep,
  sources: ReadonlyArray<SourceFile>,
  paths: PathBudget
) => {
  const handlers = handlersOf(napi, sources);
  const budget: Budget = { left: MAX_EFFECT_STEPS, exhausted: false };

  const routes: ReadonlyArray<FoundRoute> = sources
    .filter((source) => source.text.includes("HttpApiEndpoint"))
    .flatMap((source) => endpointsIn(source, parse(napi, source), handlers, budget, paths));

  return { routes, truncated: budget.exhausted };
};
