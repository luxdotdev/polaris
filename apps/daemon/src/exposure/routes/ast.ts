/** Exact-shape AST helpers for reading Next.js middleware: names, imports, exports and bindings. */
import type { SgNode } from "@ast-grep/napi";
import { stringValue } from "./source.ts";

export const kindOf = (node: SgNode | null | undefined) => (node ? String(node.kind()) : undefined);

/** Named children, without comments. */
export const named = (node: SgNode) =>
  node.children().filter((child) => child.isNamed() && kindOf(child) !== "comment");

/** Whether a node has the unnamed keyword `word` among its children: `default`, `type`. */
export const hasKeyword = (node: SgNode, word: string) =>
  node.children().some((child) => !child.isNamed() && child.text() === word);

export const isIdentifier = (node: SgNode | null | undefined, name: string) =>
  kindOf(node) === "identifier" && node?.text() === name;

/** `object.property` with both plain names. */
export const isMember = (node: SgNode | null | undefined, object: string, property: string) =>
  kindOf(node) === "member_expression" &&
  isIdentifier(node?.field("object"), object) &&
  node?.field("property")?.text() === property;

export const argumentsOf = (call: SgNode) => {
  const list = call.field("arguments");

  return list === null ? [] : named(list);
};

export const same = (left: SgNode, right: SgNode) =>
  left.range().start.index === right.range().start.index &&
  left.range().end.index === right.range().end.index;

/** A top-level value import `import { name } from "module"`: unaliased, and not `type`. */
export const imports = (root: SgNode, module: string, name: string) =>
  named(root).some(
    (statement) =>
      kindOf(statement) === "import_statement" &&
      !hasKeyword(statement, "type") &&
      stringValue(statement.field("source")) === module &&
      statement
        .findAll({ rule: { kind: "import_specifier" } })
        .some((specifier) => specifier.text() === name)
  );

export const exportsOf = (root: SgNode) =>
  named(root).filter((statement) => kindOf(statement) === "export_statement");

/** The parameters of a function when each is a plain identifier, as their nodes. */
export const parameters = (fn: SgNode): ReadonlyArray<SgNode> | undefined => {
  const single = fn.field("parameter");

  if (single !== null) return kindOf(single) === "identifier" ? [single] : undefined;
  const list = fn.field("parameters");

  const nodes = (list === null ? [] : named(list)).map((parameter) => {
    const pattern = parameter.field("pattern") ?? parameter;

    return kindOf(pattern) === "identifier" ? pattern : undefined;
  });

  return nodes.every((node) => node !== undefined) ? nodes : undefined;
};

/** For each node that binds or writes names, the part holding those names. */
const BINDING_FIELDS = new Map([
  ["variable_declarator", "name"],
  ["required_parameter", "pattern"],
  ["optional_parameter", "pattern"],
  ["catch_clause", "parameter"],
  ["function_declaration", "name"],
  ["generator_function_declaration", "name"],
  ["function_expression", "name"],
  ["class_declaration", "name"],
  ["arrow_function", "parameter"],
  ["assignment_expression", "left"],
  ["augmented_assignment_expression", "left"],
  ["update_expression", "argument"],
  ["for_in_statement", "left"],
]);

const BINDING_KINDS = [...BINDING_FIELDS.keys(), "unary_expression"];

const mentions = (target: SgNode, name: string) =>
  [target, ...target.findAll({ rule: { kind: "identifier" } })].some((node) =>
    isIdentifier(node, name)
  ) ||
  target
    .findAll({ rule: { kind: "shorthand_property_identifier_pattern" } })
    .some((node) => node.text() === name);

const targetOf = (node: SgNode) => {
  const kind = kindOf(node) ?? "";

  if (kind === "unary_expression")
    return node.field("operator")?.text() === "delete" ? node.field("argument") : null;
  const field = BINDING_FIELDS.get(kind);

  return field === undefined ? null : node.field(field);
};

/**
 * Whether anything in `scope` declares `name` again or writes to it (`name = …`, `name.x = …`,
 * `delete name.x`), other than the declaration `own`.
 */
export const rebinds = (scope: SgNode, name: string, own?: SgNode) =>
  [scope, ...scope.findAll({ rule: { any: BINDING_KINDS.map((kind) => ({ kind })) } })].some(
    (node) => {
      const target = targetOf(node);

      return target !== null && !(own !== undefined && same(target, own)) && mentions(target, name);
    }
  );
