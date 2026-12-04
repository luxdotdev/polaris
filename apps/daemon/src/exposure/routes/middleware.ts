/**
 * Next.js `middleware`/`proxy` as a guard. A route is `required` only when the middleware surely
 * runs on its whole pattern and an enforcement on an allowlist refuses anonymous requests there;
 * every other shape is `unclear`, for the live probe to settle.
 */
import { posix } from "node:path";
import type { SgNode } from "@ast-grep/napi";
import type { AstGrep } from "../../rules/patterns/native.ts";
import { routeCoverage } from "./coverage.ts";
import type { Coverage } from "./matcher.ts";
import { argsOf, lineOf, parse, stringValue, type Guard, type SourceFile } from "./source.ts";

type Covers = (route: string) => Coverage;

const yes: Covers = () => "yes";

const unknown: Covers = () => "unknown";

/** `yes` if one surely does, `no` if none can, else `unknown`. */
const anyOf = (covers: ReadonlyArray<Covers>) => (route: string) => {
  const found = covers.map((cover) => cover(route));

  if (found.includes("yes")) return "yes";

  return found.every((coverage) => coverage === "no") ? "no" : "unknown";
};

/** `no` if one surely doesn't, `yes` if all surely do, else `unknown`. */
const allOf = (covers: ReadonlyArray<Covers>) => (route: string) => {
  const found = covers.map((cover) => cover(route));

  if (found.includes("no")) return "no";

  return found.every((coverage) => coverage === "yes") ? "yes" : "unknown";
};

const NEGATED: Readonly<Record<Coverage, Coverage>> = { yes: "no", no: "yes", unknown: "unknown" };

const not =
  (covers: Covers): Covers =>
  (route) =>
    NEGATED[covers(route)];

/** An auth library or a refusal somewhere in the file: without one the middleware isn't a guard. */
const AUTH =
  /clerkMiddleware|withAuth|NextAuth|next-auth|\bauth\(|\bauth\b\s+as\s+middleware|getToken|\.protect\(|redirectToSignIn|status:\s*40[13]|redirect\([^)]*(login|sign-?in|signin|auth)/i;

/** A returned refusal: a redirect to a sign-in path, or a 401/403. */
const REFUSAL =
  /redirect\([^)]*["'`]\/(?:[\w-]+\/)*(?:login|log-in|sign-?in)\b|status:\s*40[13]\b/i;

/** next-auth v4's middleware re-exported, or wrapping the default export: it refuses anonymous requests. */
const NEXT_AUTH_MIDDLEWARE =
  /export\s*\{\s*default\b[^}]*\}\s*from\s*["']next-auth\/middleware["']|^(?=[\s\S]*from\s*["']next-auth\/middleware["'])[\s\S]*export\s+default\s+withAuth\b/;

/** Calls whose function argument is the middleware itself. */
const WRAPPERS = new Set(["clerkMiddleware", "auth", "withAuth"]);

const ENTRY_NAMES = new Set(["middleware", "proxy"]);

/** Ancestors that make what's under them conditional, unless read as an `if`. */
const BRANCHES = new Set([
  "ternary_expression",
  "binary_expression",
  "switch_statement",
  "try_statement",
  "catch_clause",
  "for_statement",
  "for_in_statement",
  "while_statement",
  "do_statement",
]);

const FUNCTIONS = new Set([
  "arrow_function",
  "function_declaration",
  "function_expression",
  "function",
]);

const same = (left: SgNode, right: SgNode) =>
  left.kind() === right.kind() &&
  left.range().start.index === right.range().start.index &&
  left.range().end.index === right.range().end.index;

const within = (outer: SgNode, inner: SgNode) =>
  outer.range().start.index <= inner.range().start.index &&
  inner.range().end.index <= outer.range().end.index;

const named = (node: SgNode) => node.children().filter((child) => child.isNamed());

const unwrap = (text: string) =>
  text
    .trim()
    .replace(/^\((.*)\)$/s, "$1")
    .trim();

/** A condition true only for anonymous requests: `!token`, `!session`, `!req.auth`. */
const anonymous = (condition: string) =>
  condition.startsWith("!") &&
  !/&&|\|\||[=<>?]|pathname|nextUrl|\burl\b|startsWith|endsWith|includes|match|test\(/i.test(
    condition
  ) &&
  /\b(token|session|user|userId|auth|jwt|isLoggedIn|isAuthenticated|isSignedIn|signedIn|loggedIn)\b/i.test(
    condition
  );

/** Clerk route matchers by name: what each list covers. */
type Lists = ReadonlyMap<string, Covers>;

/** `isProtected(req)` or `!isProtected(req)` over a known route matcher; undefined otherwise. */
const listCondition = (lists: Lists, condition: string): Covers | undefined => {
  const call = /^(!?)\s*([\w$]+)\(\s*[\w$]+\s*\)$/.exec(condition);
  const list = call === null ? undefined : lists.get(call[2] ?? "");

  if (call === null || list === undefined) return undefined;

  return call[1] === "!" ? not(list) : list;
};

/** What an `if` the node sits in demands of the route; undefined when it can't be read. */
const ifCovers = (lists: Lists, statement: SgNode, node: SgNode): Covers | undefined => {
  const consequence = statement.field("consequence");

  if (consequence === null || !within(consequence, node)) return undefined;
  const condition = unwrap(statement.field("condition")?.text() ?? "");

  return anonymous(condition) ? yes : listCondition(lists, condition);
};

/** The conditions `node` runs under within `fn`, or undefined when one can't be read. */
const pathTo = (lists: Lists, node: SgNode, fn: SgNode): ReadonlyArray<Covers> | undefined => {
  const covers: Array<Covers> = [];

  for (let at = node.parent(); at !== null && !same(at, fn); at = at.parent()) {
    if (BRANCHES.has(String(at.kind()))) return undefined;

    if (at.kind() === "if_statement") {
      const cover = ifCovers(lists, at, node);

      if (cover === undefined) return undefined;
      covers.push(cover);
    }
  }

  return covers;
};

const enclosingFunction = (node: SgNode) => {
  for (let at = node.parent(); at !== null; at = at.parent())
    if (FUNCTIONS.has(String(at.kind()))) return at;

  return undefined;
};

/** `export default <it>` or `export const middleware = <it>`. */
const exportedAsEntry = (expression: SgNode) => {
  const parent = expression.parent();

  if (parent?.kind() === "export_statement") return true;

  return (
    parent?.kind() === "variable_declarator" &&
    ENTRY_NAMES.has(parent.field("name")?.text() ?? "") &&
    parent.parent()?.parent()?.kind() === "export_statement"
  );
};

/** Whether `fn` is the middleware Next.js runs, directly or through an auth library's wrapper. */
const isEntry = (fn: SgNode) => {
  if (fn.kind() === "function_declaration")
    return (
      fn.parent()?.kind() === "export_statement" && ENTRY_NAMES.has(fn.field("name")?.text() ?? "")
    );

  if (exportedAsEntry(fn)) return true;
  const call = fn.parent()?.kind() === "arguments" ? fn.parent()?.parent() : undefined;

  return (
    call?.kind() === "call_expression" &&
    WRAPPERS.has(call.field("function")?.text() ?? "") &&
    exportedAsEntry(call)
  );
};

/** An earlier `if (isPublic(req)) return;` leaves the rest of the function to the other routes. */
const earlyReturns = (lists: Lists, fn: SgNode, node: SgNode) => {
  const covers: Array<Covers> = [];

  for (const early of fn.findAll({ rule: { kind: "return_statement" } })) {
    const before = early.range().end.index <= node.range().start.index;

    if (!before || !same(enclosingFunction(early) ?? early, fn)) continue;
    const parent = early.parent();
    const statement = parent?.kind() === "statement_block" ? parent.parent() : parent;

    if (statement?.kind() !== "if_statement") return undefined;
    const cover = listCondition(lists, unwrap(statement.field("condition")?.text() ?? ""));

    if (cover === undefined) return undefined;
    covers.push(not(cover));
  }

  return covers;
};

const firstParameter = (fn: SgNode) =>
  (fn.field("parameters") ?? fn.field("parameter"))?.find({ rule: { kind: "identifier" } })?.text();

/** `await auth.protect()`, `auth().protect()`, `redirectToSignIn()`, or a returned refusal. */
const enforces = (node: SgNode, fn: SgNode) => {
  if (node.kind() === "return_statement") {
    const [value] = named(node);

    return (
      value !== undefined &&
      ["call_expression", "new_expression", "await_expression"].includes(String(value.kind())) &&
      value.find({ rule: { kind: "ternary_expression" } }) === null &&
      REFUSAL.test(value.text())
    );
  }

  const callee = node.field("function")?.text() ?? "";

  if (callee === "redirectToSignIn") return true;
  const base = /^(.*)\.protect$/s.exec(callee)?.[1];

  if (base === undefined) return false;

  const awaited = ["await_expression", "return_statement"].includes(
    String(node.parent()?.kind() ?? "")
  );

  return base === "auth()" || (awaited && (base === "auth" || base === firstParameter(fn)));
};

/** The routes one enforcement refuses anonymous requests on. */
const enforcementCovers = (lists: Lists, node: SgNode): Covers | undefined => {
  const fn = enclosingFunction(node);

  if (fn === undefined || !enforces(node, fn)) return undefined;

  if (!isEntry(fn)) return unknown;
  const conditions = pathTo(lists, node, fn);
  const returns = earlyReturns(lists, fn, node);

  return conditions === undefined || returns === undefined
    ? unknown
    : allOf([...conditions, ...returns]);
};

const literalCovers = (node: SgNode | null | undefined): Covers => {
  const value = stringValue(node);

  return value === undefined ? unknown : routeCoverage(value);
};

/** `createRouteMatcher([...])` lists by variable name. */
const routeLists = (root: SgNode): Lists =>
  new Map(
    root
      .findAll({ rule: { kind: "variable_declarator", regex: "createRouteMatcher" } })
      .flatMap((declarator): ReadonlyArray<[string, Covers]> => {
        const name = declarator.field("name")?.text();
        const call = declarator.field("value");

        if (name === undefined || call?.kind() !== "call_expression") return [];
        const [list] = argsOf(call);

        return [[name, list?.kind() === "array" ? anyOf(named(list).map(literalCovers)) : unknown]];
      })
  );

const pairValue = (object: SgNode, key: string) =>
  named(object)
    .find(
      (child) => child.kind() === "pair" && child.field("key")?.text().replace(/["']/g, "") === key
    )
    ?.field("value") ?? undefined;

/** `{ source, has, missing }`: only `source` is a path; a condition can only make it unclear. */
const objectCovers = (object: SgNode): Covers => {
  const source = literalCovers(pairValue(object, "source"));

  const conditional =
    pairValue(object, "has") !== undefined || pairValue(object, "missing") !== undefined;

  return conditional ? (route) => (source(route) === "no" ? "no" : "unknown") : source;
};

const entryCovers = (node: SgNode): Covers =>
  node.kind() === "object" ? objectCovers(node) : literalCovers(node);

/** `config.matcher`: where the middleware runs at all. */
const configCovers = (value: SgNode | null | undefined): Covers => {
  if (value === null || value === undefined) return yes;

  return value.kind() === "array" ? anyOf(named(value).map(entryCovers)) : entryCovers(value);
};

/** Where the middleware's recognised enforcements refuse anonymous requests. */
const enforcedCovers = (root: SgNode, text: string): Covers => {
  if (NEXT_AUTH_MIDDLEWARE.test(text)) return yes;
  const lists = routeLists(root);

  const found = [
    ...root.findAll({ rule: { kind: "call_expression" } }),
    ...root.findAll({ rule: { kind: "return_statement" } }),
  ].flatMap((node) => enforcementCovers(lists, node) ?? []);

  return found.length === 0 ? unknown : anyOf(found);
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

  if (source === undefined || !AUTH.test(source.text)) return undefined;
  const root = parse(napi, source);
  const config = root.find({ rule: { kind: "pair", has: { field: "key", regex: "^matcher$" } } });

  return {
    file: source.path,
    line: config === null ? 1 : lineOf(config),
    covers: allOf([configCovers(config?.field("value")), enforcedCovers(root, source.text)]),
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
        note: "may guard it, but Polaris can't tell that it refuses anonymous requests on all of this route",
      };
};
