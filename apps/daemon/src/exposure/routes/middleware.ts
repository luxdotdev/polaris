/**
 * Next.js `middleware`/`proxy` as a guard. A route is `required` only when the middleware surely
 * runs on its whole pattern and an exact AST shape (Clerk's `auth.protect()`, next-auth's own
 * middleware) refuses anonymous requests there; anywhere else it may run, the route is `unclear`.
 */
import { posix } from "node:path";
import type { SgNode } from "@ast-grep/napi";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { routeCoverage } from "./coverage.ts";
import type { Coverage } from "./matcher.ts";
import { lineOf, parse, stringValue, type Guard, type SourceFile } from "./source.ts";

type Covers = (route: string) => Coverage;

const yes: Covers = () => "yes";

const unknown: Covers = () => "unknown";

/** `yes` if one surely does, `no` if none can, else `unknown`. */
const anyOf = (covers: ReadonlyArray<Covers>) => (route: string) => {
  const found = covers.map((cover) => cover(route));

  if (found.includes("yes")) return "yes";

  return found.length > 0 && found.every((coverage) => coverage === "no") ? "no" : "unknown";
};

const NEGATED: Readonly<Record<Coverage, Coverage>> = { yes: "no", no: "yes", unknown: "unknown" };

const not =
  (covers: Covers): Covers =>
  (route) =>
    NEGATED[covers(route)];

const kindOf = (node: SgNode | null | undefined) => (node ? String(node.kind()) : undefined);

/** Named children, without comments. */
const named = (node: SgNode) =>
  node.children().filter((child) => child.isNamed() && kindOf(child) !== "comment");

const isIdentifier = (node: SgNode | null | undefined, name: string) =>
  kindOf(node) === "identifier" && node?.text() === name;

/** `object.property` with both plain names. */
const isMember = (node: SgNode | null | undefined, object: string, property: string) =>
  kindOf(node) === "member_expression" &&
  isIdentifier(node?.field("object"), object) &&
  node?.field("property")?.text() === property;

const argumentsOf = (call: SgNode) => {
  const list = call.field("arguments");

  return list === null ? [] : named(list);
};

/** A top-level `import { name } from "module"`, unaliased. */
const imports = (root: SgNode, module: string, name: string) =>
  named(root).some(
    (statement) =>
      kindOf(statement) === "import_statement" &&
      stringValue(statement.field("source")) === module &&
      statement
        .findAll({ rule: { kind: "import_specifier" } })
        .some((specifier) => specifier.text() === name)
  );

const exportsOf = (root: SgNode) =>
  named(root).filter((statement) => kindOf(statement) === "export_statement");

/** `export const <name> = <value>` at the top level. */
const exportedConst = (root: SgNode, names: ReadonlySet<string>) =>
  exportsOf(root).flatMap((statement) => {
    const declaration = statement.field("declaration");

    if (kindOf(declaration) !== "lexical_declaration" || declaration === null) return [];

    return named(declaration).flatMap((declarator) => {
      const value = declarator.field("value");
      const name = declarator.field("name")?.text() ?? "";

      return names.has(name) && value !== null ? [value] : [];
    });
  });

/** The parameter names of a function, when each is a plain identifier. */
const parameters = (fn: SgNode): ReadonlyArray<string> | undefined => {
  const single = fn.field("parameter");

  if (single !== null) return kindOf(single) === "identifier" ? [single.text()] : undefined;
  const list = fn.field("parameters");

  const names = (list === null ? [] : named(list)).map((parameter) => {
    const pattern = parameter.field("pattern") ?? parameter;

    return kindOf(pattern) === "identifier" ? pattern.text() : undefined;
  });

  return names.every((name) => name !== undefined) ? names : undefined;
};

/** An `if` with no `else` whose consequence starts with the statement `starts` accepts. */
const guardedBy = (statement: SgNode, starts: (first: SgNode) => boolean) => {
  if (kindOf(statement) !== "if_statement" || statement.field("alternative") !== null)
    return undefined;
  const consequence = statement.field("consequence");

  const [first] =
    kindOf(consequence) === "statement_block" && consequence ? named(consequence) : [consequence];

  if (first === null || first === undefined || !starts(first)) return undefined;

  return named(statement.field("condition") ?? statement)[0];
};

const exits = (statement: SgNode) =>
  ["return_statement", "throw_statement"].includes(kindOf(statement) ?? "") ||
  statement.find({ rule: { any: [{ kind: "return_statement" }, { kind: "throw_statement" }] } }) !==
    null;

/**
 * Walks a body's top-level statements in order: each `read` coverage counts until a statement
 * that may return or throw, after which nothing later is sure to run.
 */
const walkBody = (body: SgNode | null, read: (statement: SgNode) => Covers | undefined) => {
  const found: Array<Covers> = [];

  for (const statement of kindOf(body) === "statement_block" && body ? named(body) : []) {
    const cover = read(statement);

    if (cover !== undefined) found.push(cover);

    if (exits(statement)) break;
  }

  return found;
};

/** What a `createRouteMatcher(...)` call's list covers: only its string literals can say `yes`. */
const listCovers = (call: SgNode): Covers => {
  const [list, ...rest] = argumentsOf(call);

  if (rest.length > 0 || list === undefined || kindOf(list) !== "array") return unknown;

  return anyOf(
    named(list).map((entry) => {
      const value = kindOf(entry) === "string" ? stringValue(entry) : undefined;

      return value === undefined ? unknown : routeCoverage(value);
    })
  );
};

/** `const isX = createRouteMatcher([...])` at the top level, by variable name. */
const routeLists = (root: SgNode): ReadonlyMap<string, Covers> => {
  const lists = new Map<string, Covers>();

  if (!imports(root, CLERK, "createRouteMatcher")) return lists;

  for (const statement of named(root)) {
    if (kindOf(statement) !== "lexical_declaration" || !statement.text().startsWith("const"))
      continue;

    for (const declarator of named(statement)) {
      const value = declarator.field("value");
      const name = declarator.field("name");

      if (kindOf(name) !== "identifier" || kindOf(value) !== "call_expression" || !value || !name)
        continue;

      if (isIdentifier(value.field("function"), "createRouteMatcher"))
        lists.set(name.text(), listCovers(value));
    }
  }

  return lists;
};

const CLERK = "@clerk/nextjs/server";

/** `await <auth>.protect(...)` as a statement. */
const protects = (auth: string) => (statement: SgNode) => {
  const [awaited] = kindOf(statement) === "expression_statement" ? named(statement) : [];
  const [call] = kindOf(awaited) === "await_expression" && awaited ? named(awaited) : [];

  return kindOf(call) === "call_expression" && isMember(call?.field("function"), auth, "protect");
};

/** `isX(req)` or `!isX(req)` over a literal route list: the routes it's true on. */
const listCondition = (
  lists: ReadonlyMap<string, Covers>,
  request: string,
  condition: SgNode | undefined
) => {
  const negated =
    kindOf(condition) === "unary_expression" && condition?.field("operator")?.text() === "!";

  const call = negated ? condition?.field("argument") : condition;
  const [argument, ...rest] = call && kindOf(call) === "call_expression" ? argumentsOf(call) : [];
  const list = lists.get(call?.field("function")?.text() ?? "");

  if (
    list === undefined ||
    kindOf(call?.field("function")) !== "identifier" ||
    rest.length > 0 ||
    !isIdentifier(argument, request)
  )
    return undefined;

  return negated ? not(list) : list;
};

/** (a) `clerkMiddleware(async (auth, req) => { ... await auth.protect() ... })`. */
const clerkCovers = (root: SgNode, call: SgNode): ReadonlyArray<Covers> => {
  const [callback, ...rest] = argumentsOf(call);

  if (
    !isIdentifier(call.field("function"), "clerkMiddleware") ||
    !imports(root, CLERK, "clerkMiddleware")
  )
    return [];

  if (
    callback === undefined ||
    rest.length > 1 ||
    !["arrow_function", "function_expression"].includes(kindOf(callback) ?? "")
  )
    return [];
  const [auth, request] = parameters(callback) ?? [];

  if (auth === undefined) return [];
  const lists = routeLists(root);

  return walkBody(callback.field("body"), (statement) => {
    if (protects(auth)(statement)) return yes;
    const condition = guardedBy(statement, protects(auth));

    return condition === undefined || request === undefined
      ? undefined
      : listCondition(lists, request, condition);
  });
};

const ENTRY_NAMES = new Set(["middleware", "proxy"]);

/** (b) `export { default } from "next-auth/middleware"`. */
const nextAuth = (statement: SgNode) =>
  stringValue(statement.field("source")) === "next-auth/middleware" &&
  statement
    .findAll({ rule: { kind: "export_specifier" } })
    .some((specifier) => specifier.text() === "default");

/** Where the exported middleware's recognised enforcements refuse anonymous requests. */
const enforcedCovers = (root: SgNode): Covers => {
  const found = exportsOf(root).flatMap((statement) => {
    if (nextAuth(statement)) return [yes];
    const value = statement.field("value");

    return kindOf(value) === "call_expression" && value ? clerkCovers(root, value) : [];
  });

  const exported = exportedConst(root, ENTRY_NAMES).flatMap((value) =>
    kindOf(value) === "call_expression" ? clerkCovers(root, value) : []
  );

  return anyOf([...found, ...exported]);
};

const literalCovers = (node: SgNode | null | undefined): Covers => {
  const value = kindOf(node) === "string" ? stringValue(node) : undefined;

  return value === undefined ? unknown : routeCoverage(value);
};

const pairValue = (object: SgNode, key: string) =>
  named(object)
    .find(
      (entry) =>
        kindOf(entry) === "pair" &&
        (entry.field("key")?.text() === key || stringValue(entry.field("key")) === key)
    )
    ?.field("value") ?? undefined;

/** `{ source, has, missing }`: only `source` is a path; a condition can only make it unclear. */
const objectCovers = (object: SgNode): Covers => {
  if (!named(object).every((entry) => kindOf(entry) === "pair")) return unknown;
  const source = literalCovers(pairValue(object, "source"));

  const conditional =
    pairValue(object, "has") !== undefined || pairValue(object, "missing") !== undefined;

  return conditional ? (route) => (source(route) === "no" ? "no" : "unknown") : source;
};

const entryCovers = (node: SgNode): Covers =>
  kindOf(node) === "object" ? objectCovers(node) : literalCovers(node);

/** Where the middleware runs at all, and the line that says so. */
interface Runs {
  readonly covers: Covers;
  readonly line: number;
}

/** `export const config = { matcher }`. */
const configCovers = (root: SgNode): Runs => {
  const [config] = exportedConst(root, new Set(["config"]));

  if (config === undefined) return { covers: yes, line: 1 };

  if (kindOf(config) !== "object" || !named(config).every((entry) => kindOf(entry) === "pair"))
    return { covers: unknown, line: lineOf(config) };
  const matcher = pairValue(config, "matcher");

  if (matcher === undefined) return { covers: yes, line: lineOf(config) };

  return {
    covers:
      kindOf(matcher) === "array" ? anyOf(named(matcher).map(entryCovers)) : entryCovers(matcher),
    line: lineOf(matcher),
  };
};

export interface Middleware {
  readonly file: string;
  readonly line: number;
  readonly covers: Covers;
}

const MIDDLEWARE = /^(src\/)?(middleware|proxy)\.(ts|js|mjs|tsx)$/;

export const middlewareOf = (
  napi: AstGrep,
  service: string,
  sources: ReadonlyArray<SourceFile>
): Middleware | undefined => {
  const source = sources.find((file) =>
    MIDDLEWARE.test(service === "." ? file.path : file.path.slice(service.length + 1))
  );

  if (source === undefined) return undefined;
  const root = parse(napi, source);
  const config = configCovers(root);
  const enforced = enforcedCovers(root);

  return {
    file: source.path,
    line: config.line,
    covers: (route) => {
      const runs = config.covers(route);

      if (runs === "no") return "no";

      return runs === "yes" && enforced(route) === "yes" ? "yes" : "unknown";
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
        note: "runs here, but Polaris doesn't recognise a check that refuses anonymous requests on all of this route",
      };
};
