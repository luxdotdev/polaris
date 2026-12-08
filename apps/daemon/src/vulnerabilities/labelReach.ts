import type { SgNode } from "@ast-grep/napi";
import { posix } from "node:path";
import { kindOf, exportsOf, hasKeyword, named, rebinds, same } from "../exposure/routes/ast.ts";
import { stringValue } from "../exposure/routes/source.ts";
import type { loadAstGrep } from "../rules/patterns/native.ts";
import { type Span, overlaps } from "./labelDiff.ts";

type Ast = Awaited<ReturnType<typeof loadAstGrep>>;

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"];

const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

export const sourcePath = (path: string) => SOURCE.test(path);

const syntax = (api: Ast, path: string, text: string): SgNode =>
  api.parse(path.endsWith("x") ? api.Lang.Tsx : api.Lang.TypeScript, text).root();

const hasSyntaxError = (root: SgNode) => root.find({ rule: { kind: "ERROR" } }) !== null;

const nodeSpan = (node: SgNode): Span => {
  const { start, end } = node.range();

  return { start: start.line + 1, end: end.line + (end.column === 0 ? 0 : 1) };
};

/** Multiple resolvable paths are uncertain only for those targets. */
const possibleSources = (from: string, specifier: string, paths: ReadonlySet<string>) => {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return [];
  const path = posix.join(posix.dirname(from), specifier);

  if (paths.has(path)) return sourcePath(path) ? [path] : [];

  return EXTENSIONS.flatMap((ext) => [`${path}${ext}`, `${path}/index${ext}`]).filter((p) =>
    paths.has(p)
  );
};

const useSpan = (node: SgNode) => {
  const parent = node.parent();
  const callee = kindOf(parent) === "call_expression" ? parent?.field("function") : null;

  return nodeSpan(parent && callee && same(callee, node) ? parent : node);
};

const usedOnEdits = (root: SgNode, edits: ReadonlyArray<Span>) =>
  new Set(
    root
      .findAll({
        rule: { kind: "identifier", not: { inside: { kind: "import_statement", stopBy: "end" } } },
      })
      .filter((node) => edits.some((edit) => overlaps(edit, useSpan(node))))
      .map((node) => node.text())
  );

const importedNames = (
  statement: SgNode,
  used: ReadonlySet<string>,
  edits: ReadonlyArray<Span>
) => {
  const source = statement.field("source");
  const sourceTouched = source !== null && edits.some((edit) => overlaps(edit, nodeSpan(source)));

  return statement.findAll({ rule: { kind: "import_specifier" } }).flatMap((specifier) => {
    if (hasKeyword(specifier, "type")) return [];
    const imported = specifier.field("name")?.text();
    const local = specifier.field("alias")?.text() ?? imported;
    const touched = sourceTouched || edits.some((edit) => overlaps(edit, nodeSpan(specifier)));

    return imported !== undefined && local !== undefined && (used.has(local) || touched)
      ? [{ imported, local }]
      : [];
  });
};

type Reference = { readonly path: string; readonly name: string | null };

export const changedImports = (
  api: Ast,
  path: string,
  text: string,
  edits: ReadonlyArray<Span>,
  paths: ReadonlySet<string>
): ReadonlyArray<Reference> | undefined => {
  const root = syntax(api, path, text);

  if (hasSyntaxError(root)) return undefined;
  const used = usedOnEdits(root, edits);

  return named(root).flatMap((statement) => {
    if (kindOf(statement) !== "import_statement" || hasKeyword(statement, "type")) return [];
    const specifier = stringValue(statement.field("source"));
    const targets = specifier === undefined ? [] : possibleSources(path, specifier, paths);

    if (targets.length === 0) return [];
    const imports = importedNames(statement, used, edits);

    return targets.flatMap((path) =>
      imports.map(({ imported, local }) => ({
        path,
        name: targets.length === 1 && !rebinds(root, local) ? imported : null,
      }))
    );
  });
};

const definitions = (node: SgNode) =>
  kindOf(node) === "lexical_declaration" ? named(node) : [node];

const declaredNames = (node: SgNode) =>
  definitions(node).flatMap((definition) => {
    const name = definition.field("name")?.text();

    return name === undefined ? [] : [[name, nodeSpan(definition)] as const];
  });

const localExports = (statement: SgNode, locals: ReadonlyMap<string, Span>) => {
  const decl = statement.field("declaration");

  if (decl !== null) return declaredNames(decl);

  if (statement.field("source") !== null) return [];

  return statement.findAll({ rule: { kind: "export_specifier" } }).flatMap((specifier) => {
    if (hasKeyword(specifier, "type")) return [];
    const name = specifier.field("name")?.text();
    const alias = specifier.field("alias")?.text() ?? name;
    const span = name === undefined ? undefined : locals.get(name);

    return alias === undefined || span === undefined ? [] : [[alias, span] as const];
  });
};

/** A missing requested export means we cannot prove that the cited location is unrelated. */
export const reachedSpans = (
  api: Ast,
  path: string,
  text: string,
  reached: ReadonlySet<string>
) => {
  const root = syntax(api, path, text);

  if (hasSyntaxError(root)) return undefined;

  const locals = new Map(
    named(root).flatMap((node) => declaredNames(node.field("declaration") ?? node))
  );

  const exported = new Map(exportsOf(root).flatMap((node) => localExports(node, locals)));
  const spans: Array<Span> = [];

  for (const name of reached) {
    const span = exported.get(name);

    if (span === undefined) return undefined;
    spans.push(span);
  }

  return spans;
};
