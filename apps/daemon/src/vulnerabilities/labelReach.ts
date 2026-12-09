import type { SgNode } from "@ast-grep/napi";
import { posix } from "node:path";
import { argumentsOf, isIdentifier, isMember, kindOf, named } from "../exposure/routes/ast.ts";
import {
  decodeLiteral,
  SOURCE_EXTENSIONS,
  isSource,
  parse,
  stringValue,
} from "../exposure/routes/source.ts";
import type { loadAstGrep } from "../rules/patterns/native.ts";
import { type Modes, regularMode, throughSymlink } from "./labelSnapshot.ts";

export const sourcePath = isSource;

const EMITTED = new Map([
  [".js", [".ts", ".tsx"]],
  [".mjs", [".mts"]],
  [".cjs", [".cts"]],
]);

const relative = (specifier: string) =>
  specifier === "." ||
  specifier === ".." ||
  specifier.startsWith("./") ||
  specifier.startsWith("../");

export const jsonTarget = (path: string) => posix.extname(path) === ".json";

const extensions = [...SOURCE_EXTENSIONS, ".json"];

const candidatePaths = (path: string) => {
  const ext = posix.extname(path);

  if (ext === "")
    return [
      path,
      ...extensions.flatMap((ext) => [`${path}${ext}`, posix.join(path, `index${ext}`)]),
    ];
  const stem = path.slice(0, -ext.length);

  return [path, ...(EMITTED.get(ext) ?? []).map((suffix) => `${stem}${suffix}`)];
};

const resolveImport = (from: string, specifier: string, paths: Modes) => {
  const raw = `${posix.dirname(from)}/${specifier}`;
  const candidates = candidatePaths(posix.normalize(raw));

  if (throughSymlink(paths, raw) || candidates.some((path) => throughSymlink(paths, path)))
    return undefined;
  const tracked = candidates.filter((path) => paths.has(path));

  return tracked.length > 0 && tracked.every((path) => regularMode(paths.get(path)))
    ? tracked
    : undefined;
};

const uncertainTemplate = (node: SgNode) => {
  const parts = named(node);
  const substitution = parts.findIndex((part) => part.kind() === "template_substitution");

  const prefix = (substitution < 0 ? parts : parts.slice(0, substitution))
    .map((part) => part.text())
    .join("");

  const decoded = decodeLiteral(prefix);

  return decoded === undefined || relative(decoded);
};

const loader = (callee: SgNode | null) => {
  while (kindOf(callee) === "parenthesized_expression" && callee !== null)
    callee = named(callee)[0] ?? null;

  return (
    kindOf(callee) === "import" ||
    isIdentifier(callee, "require") ||
    isMember(callee, "module", "require") ||
    (kindOf(callee) === "subscript_expression" &&
      isIdentifier(callee?.field("object"), "module") &&
      stringValue(callee?.field("index")) === "require")
  );
};

const relativeOperand = (node: SgNode | null | undefined) => {
  const specifier = stringValue(node);

  return specifier !== undefined && relative(specifier);
};

const unboundedLoader = (call: SgNode) =>
  loader(call.field("function")) && !relativeOperand(argumentsOf(call)[0]);

const unboundedModule = (node: SgNode) => {
  const operand = node.field("source");

  return operand !== null && !relativeOperand(operand);
};

const moduleStatements = ["import_statement", "export_statement", "import_require_clause"];

/** Candidate modules from relative literals, or undefined when reach cannot be bounded. */
export const referencedModules = (
  api: Awaited<ReturnType<typeof loadAstGrep>>,
  path: string,
  text: string,
  paths: Modes
): ReadonlySet<string> | undefined => {
  const root = parse(api, { path, text });

  if (root.find({ rule: { kind: "ERROR" } }) !== null) return undefined;

  if (root.findAll({ rule: { kind: "template_string" } }).some(uncertainTemplate)) return undefined;

  if (root.findAll({ rule: { kind: "call_expression" } }).some(unboundedLoader)) return undefined;

  if (
    root
      .findAll({ rule: { any: moduleStatements.map((kind) => ({ kind })) } })
      .some(unboundedModule)
  )
    return undefined;
  const modules = new Set<string>();

  for (const literal of root.findAll({ rule: { kind: "string" } })) {
    const specifier = stringValue(literal);

    if (specifier === undefined) return undefined;

    if (!relative(specifier)) continue;
    const targets = resolveImport(path, specifier, paths);

    if (targets === undefined) return undefined;

    for (const target of targets) modules.add(target);
  }

  return modules;
};
