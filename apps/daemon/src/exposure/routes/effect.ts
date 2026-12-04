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
  joinPath,
  lineOf,
  methodCall,
  parse,
  stringValue,
  type FoundRoute,
  type Guard,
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

/** Scopes from the API and group chains a named group or endpoint is added into, outermost last. */
const outerScopes = (root: SgNode, name: string | undefined, depth = 0): ReadonlyArray<Scope> => {
  if (name === undefined || depth > 3) return [];

  return root
    .findAll({ rule: { kind: "identifier", regex: `^${name.replace(/\$/g, "\\$")}$` } })
    .flatMap((use) => {
      const added = addedTo(use);

      if (added === undefined) return [];

      return [scopeOf(added.links), ...outerScopes(root, boundName(added.top), depth + 1)];
    });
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
  handlers: ReturnType<typeof handlersOf>
): ReadonlyArray<FoundRoute> => {
  const security = securityMiddleware(root);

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
          ? outerScopes(root, boundName(own.top))
          : [scopeOf(added.links), ...outerScopes(root, boundName(added.top))]),
      ];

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

export const effectRoutes = (
  napi: AstGrep,
  sources: ReadonlyArray<SourceFile>
): ReadonlyArray<FoundRoute> => {
  const handlers = handlersOf(napi, sources);

  return sources
    .filter((source) => source.text.includes("HttpApiEndpoint"))
    .flatMap((source) => endpointsIn(source, parse(napi, source), handlers));
};
