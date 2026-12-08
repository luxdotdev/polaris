import type { SgNode } from "@ast-grep/napi";
import { posix } from "node:path";
import { kindOf, exportsOf, hasKeyword, named, rebinds, same } from "../exposure/routes/ast.ts";
import { SOURCE_EXTENSIONS, isSource, stringValue } from "../exposure/routes/source.ts";
import type { loadAstGrep } from "../rules/patterns/native.ts";
import { type Span, overlaps } from "./labelDiff.ts";

type Ast = Awaited<ReturnType<typeof loadAstGrep>>;

export const sourcePath = isSource;

const syntax = (api: Ast, path: string, text: string): SgNode =>
  api.parse(path.endsWith("x") ? api.Lang.Tsx : api.Lang.TypeScript, text).root();

const hasSyntaxError = (root: SgNode) => root.find({ rule: { kind: "ERROR" } }) !== null;

const nodeSpan = (node: SgNode): Span => {
  const { start, end } = node.range();

  return { start: start.line + 1, end: end.line + (end.column === 0 ? 0 : 1) };
};

const EMITTED = new Map([
  [".js", [".ts", ".tsx"]],
  [".mjs", [".mts"]],
  [".cjs", [".cts"]],
]);

type Resolution =
  | { readonly kind: "resolved"; readonly path: string }
  | { readonly kind: "uncertain"; readonly candidates: ReadonlyArray<string> }
  | { readonly kind: "outside" };

const relative = (specifier: string) =>
  specifier === "." ||
  specifier === ".." ||
  specifier.startsWith("./") ||
  specifier.startsWith("../");

const candidatePaths = (path: string) => {
  const ext = posix.extname(path);

  if (ext === "")
    return SOURCE_EXTENSIONS.flatMap((ext) => [`${path}${ext}`, posix.join(path, `index${ext}`)]);

  if (!sourcePath(path)) return [];
  const stem = path.slice(0, -ext.length);

  return [path, ...(EMITTED.get(ext) ?? []).map((suffix) => `${stem}${suffix}`)];
};

const resolveImport = (
  from: string,
  specifier: string | undefined,
  paths: ReadonlySet<string>
): Resolution => {
  if (specifier === undefined) return { kind: "uncertain", candidates: [] };

  if (!relative(specifier)) return { kind: "outside" };
  const path = posix.join(posix.dirname(from), specifier);
  const candidates = candidatePaths(path).filter((candidate) => paths.has(candidate));
  const [only, ...others] = candidates;

  return only !== undefined && others.length === 0
    ? { kind: "resolved", path: only }
    : { kind: "uncertain", candidates };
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

type Binding = { readonly imported: string | null; readonly node: SgNode; readonly local: string };

const namedBinding = (node: SgNode): ReadonlyArray<Binding> => {
  if (hasKeyword(node, "type")) return [];
  const imported = node.field("name")?.text();

  return imported === undefined
    ? []
    : [{ imported, node, local: node.field("alias")?.text() ?? imported }];
};

const bindingsOf = (node: SgNode): ReadonlyArray<Binding> => {
  if (kindOf(node) === "named_imports") return named(node).flatMap(namedBinding);
  const local = kindOf(node) === "identifier" ? node : named(node)[0];

  return local === undefined ? [] : [{ imported: null, node, local: local.text() }];
};

const valueImports = (root: SgNode) =>
  named(root).flatMap((statement) => {
    if (kindOf(statement) !== "import_statement" || hasKeyword(statement, "type")) return [];
    const clause = named(statement).find((node) => kindOf(node) === "import_clause");
    const bindings = clause === undefined ? [] : named(clause).flatMap(bindingsOf);

    const hasValueImport =
      clause === undefined ||
      bindings.length > 0 ||
      named(clause).some((node) => kindOf(node) === "named_imports" && named(node).length === 0);

    return hasValueImport ? [{ statement, source: statement.field("source"), bindings }] : [];
  });

type Reference = { readonly path: string; readonly name: string | null };

const overlapsNode = (edits: ReadonlyArray<Span>, node: SgNode) =>
  edits.some((edit) => overlaps(edit, nodeSpan(node)));

const changedReferences = (
  resolved: string,
  root: SgNode,
  bindings: ReadonlyArray<Binding>,
  sideEffectChanged: boolean
): ReadonlyArray<Reference> =>
  sideEffectChanged
    ? [{ path: resolved, name: null }]
    : bindings.map(({ imported, local }) => ({
        path: resolved,
        name: rebinds(root, local) ? null : imported,
      }));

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
  const refs: Array<Reference> = [];

  for (const { statement, source, bindings } of valueImports(root)) {
    const resolution = resolveImport(path, stringValue(source), paths);

    if (resolution.kind === "outside") continue;
    const sourceTouched = source !== null && overlapsNode(edits, source);

    const touched = bindings.filter(
      ({ local, node }) => sourceTouched || used.has(local) || overlapsNode(edits, node)
    );

    const sideEffectChanged = bindings.length === 0 && overlapsNode(edits, statement);

    if (resolution.kind === "resolved") {
      refs.push(...changedReferences(resolution.path, root, touched, sideEffectChanged));
      continue;
    }

    refs.push({ path, name: null });

    if (touched.length === 0 && !sideEffectChanged) continue;

    // Without a candidate, the affected JS/TS targets cannot be bounded.
    if (resolution.candidates.length === 0) return undefined;

    for (const candidate of resolution.candidates) refs.push({ path: candidate, name: null });
  }

  return refs;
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
  reached: ReadonlySet<string>,
  paths: ReadonlySet<string>
) => {
  const root = syntax(api, path, text);

  if (hasSyntaxError(root)) return undefined;

  if (
    valueImports(root).some(
      ({ source }) => resolveImport(path, stringValue(source), paths).kind === "uncertain"
    )
  )
    return undefined;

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
