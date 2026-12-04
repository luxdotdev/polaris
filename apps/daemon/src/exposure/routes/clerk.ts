/**
 * Clerk's `clerkMiddleware(async (auth, req) => { … await auth.protect() … })`, read as an exact
 * AST shape: where its `protect()` surely runs, as route coverage; any other shape is `unknown`.
 */
import type { SgNode } from "@ast-grep/napi";
import {
  argumentsOf,
  imports,
  isIdentifier,
  isMember,
  kindOf,
  named,
  parameters,
  rebinds,
  same,
} from "./ast.ts";
import { anyOf, not, routeCoverage, unknown, yes, type Covers } from "./coverage.ts";
import { stringValue } from "./source.ts";

const CLERK = "@clerk/nextjs/server";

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

/** A letter whose case Clerk's matcher ignores, or any non-ASCII character it may fold. */
const CASED = /[A-Z\u0080-\uffff]/;

/**
 * Clerk matches case-insensitively: a `no` that letter case may decide is only `unknown`, and an
 * exclusion or lookahead, whose letters case-folding also widens, is `unknown` throughout.
 */
const caseBlind = (entry: string): Covers => {
  if (entry.includes("(?")) return unknown;
  const covers = routeCoverage(entry);

  return (route) => {
    const coverage = covers(route);

    return coverage === "no" && (CASED.test(entry) || CASED.test(route)) ? "unknown" : coverage;
  };
};

/** What a `createRouteMatcher(...)` call's list covers: only its string literals can say `yes`. */
const listCovers = (call: SgNode): Covers => {
  const [list, ...rest] = argumentsOf(call);

  if (rest.length > 0 || list === undefined || kindOf(list) !== "array") return unknown;

  return anyOf(
    named(list).map((entry) => {
      const value = kindOf(entry) === "string" ? stringValue(entry) : undefined;

      return value === undefined ? unknown : caseBlind(value);
    })
  );
};

/** `const isX = createRouteMatcher([...])` at the top level, by variable name. */
const routeLists = (root: SgNode): ReadonlyMap<string, Covers> => {
  const lists = new Map<string, Covers>();

  if (!imports(root, CLERK, "createRouteMatcher")) return lists;

  for (const statement of named(root)) {
    const isConst = statement.children()[0]?.text() === "const";

    if (kindOf(statement) !== "lexical_declaration" || !isConst) continue;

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

/** `await <auth>.protect(...)` as a statement. */
const protects = (auth: string) => (statement: SgNode) => {
  const [awaited] = kindOf(statement) === "expression_statement" ? named(statement) : [];
  const [call] = kindOf(awaited) === "await_expression" && awaited ? named(awaited) : [];

  return kindOf(call) === "call_expression" && isMember(call?.field("function"), auth, "protect");
};

/** `<auth>.protect(...)`: the one use of `auth` that can't alias or change it. */
const callsProtect = (use: SgNode) => {
  const member = use.parent();
  const call = member?.parent();

  return (
    kindOf(member) === "member_expression" &&
    member?.field("property")?.text() === "protect" &&
    kindOf(call) === "call_expression" &&
    call !== null &&
    call !== undefined &&
    member !== null &&
    same(call.field("function") ?? call, member)
  );
};

/** Whether every mention of `auth` in the body is a `protect()` call on it. */
const onlyProtects = (body: SgNode | null, auth: string) =>
  body === null ||
  (body
    .findAll({ rule: { kind: "identifier" } })
    .every((use) => use.text() !== auth || callsProtect(use)) &&
    body
      .findAll({ rule: { kind: "shorthand_property_identifier" } })
      .every((use) => use.text() !== auth));

interface Callback {
  readonly node: SgNode;
  readonly auth: string;
  readonly request: string | undefined;
  readonly lists: ReadonlyMap<string, Covers>;
}

/** `isX(req)` or `!isX(req)` over a literal route list nothing in the callback rebinds. */
const listCondition = (callback: Callback, condition: SgNode | undefined) => {
  const negated =
    kindOf(condition) === "unary_expression" && condition?.field("operator")?.text() === "!";

  const call = negated ? condition?.field("argument") : condition;
  const callee = call?.field("function");
  const [argument, ...rest] = call && kindOf(call) === "call_expression" ? argumentsOf(call) : [];
  const list = callee ? callback.lists.get(callee.text()) : undefined;

  if (
    list === undefined ||
    callee === null ||
    callee === undefined ||
    kindOf(callee) !== "identifier" ||
    rest.length > 0 ||
    callback.request === undefined ||
    !isIdentifier(argument, callback.request) ||
    rebinds(callback.node, callee.text())
  )
    return unknown;

  return negated ? not(list) : list;
};

const readStatement = (callback: Callback) => (statement: SgNode) => {
  if (protects(callback.auth)(statement)) return yes;
  const condition = guardedBy(statement, protects(callback.auth));

  return condition === undefined ? undefined : listCondition(callback, condition);
};

/** (a) What `clerkMiddleware(callback)` refuses anonymous requests on; `unknown` for any other shape. */
export const clerkCovers = (root: SgNode, call: SgNode): Covers => {
  const [node, ...rest] = argumentsOf(call);

  if (
    !isIdentifier(call.field("function"), "clerkMiddleware") ||
    !imports(root, CLERK, "clerkMiddleware") ||
    node === undefined ||
    rest.length > 1 ||
    !["arrow_function", "function_expression"].includes(kindOf(node) ?? "")
  )
    return unknown;
  const [auth, request] = parameters(node) ?? [];

  if (
    auth === undefined ||
    rebinds(node, auth.text(), auth) ||
    !onlyProtects(node.field("body"), auth.text())
  )
    return unknown;

  const callback: Callback = {
    node,
    auth: auth.text(),
    request:
      request === undefined || rebinds(node, request.text(), request) ? undefined : request.text(),
    lists: routeLists(root),
  };

  return anyOf(walkBody(node.field("body"), readStatement(callback)));
};
