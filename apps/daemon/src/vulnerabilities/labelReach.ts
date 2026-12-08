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

const nodeSpan = (node: SgNode): Span => {
  const { start, end } = node.range();

  return { start: start.line + 1, end: end.line + (end.column === 0 ? 0 : 1) };
};

/** Resolve only an unambiguous local source file. Don't infer aliases or package resolution. */
const resolveSource = (from: string, specifier: string, paths: ReadonlySet<string>) => {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return undefined;
  const path = posix.join(posix.dirname(from), specifier);

  if (paths.has(path)) return sourcePath(path) ? path : undefined;

  const candidates = EXTENSIONS.flatMap((extension) => [
    `${path}${extension}`,
    `${path}/index${extension}`,
  ]);

  const matched = candidates.filter((candidate) => paths.has(candidate));

  return matched.length === 1 ? matched[0] : undefined;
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

const importedNames = (statement: SgNode, used: ReadonlySet<string>, root: SgNode) =>
  statement.findAll({ rule: { kind: "import_specifier" } }).flatMap((specifier) => {
    if (hasKeyword(specifier, "type")) return [];
    const imported = specifier.field("name")?.text();
    const local = specifier.field("alias")?.text() ?? imported;

    return imported !== undefined && local !== undefined && used.has(local) && !rebinds(root, local)
      ? [imported]
      : [];
  });

export const changedImports = (
  api: Ast,
  path: string,
  text: string,
  edits: ReadonlyArray<Span>,
  paths: ReadonlySet<string>
) => {
  const root = syntax(api, path, text);
  const used = usedOnEdits(root, edits);

  return named(root).flatMap((statement) => {
    if (kindOf(statement) !== "import_statement" || hasKeyword(statement, "type")) return [];
    const specifier = stringValue(statement.field("source"));
    const target = specifier === undefined ? undefined : resolveSource(path, specifier, paths);

    return target === undefined
      ? []
      : importedNames(statement, used, root).map((name) => ({ path: target, name }));
  });
};

export const reachedSpans = (api: Ast, path: string, text: string, reached: ReadonlySet<string>) =>
  exportsOf(syntax(api, path, text)).flatMap((statement) => {
    const decl = statement.field("declaration");

    if (decl == null) return [];
    const definitions = kindOf(decl) === "lexical_declaration" ? named(decl) : [decl];

    return definitions.flatMap((definition) => {
      const name = definition.field("name")?.text();

      return name !== undefined && reached.has(name) ? [nodeSpan(definition)] : [];
    });
  });
