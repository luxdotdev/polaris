import type { SgNode } from "@ast-grep/napi";
import { posix } from "node:path";
import { isIdentifier, kindOf } from "../exposure/routes/ast.ts";
import {
  argsOf,
  SOURCE_EXTENSIONS,
  isSource,
  parse,
  stringValue,
} from "../exposure/routes/source.ts";
import type { loadAstGrep } from "../rules/patterns/native.ts";

export const sourcePath = isSource;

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

const MODULE_SYNTAX = [
  "import_statement",
  "export_statement",
  "import_require_clause",
  "call_expression",
];

const specifiersOf = (node: SgNode): ReadonlyArray<string | undefined> => {
  if (kindOf(node) === "call_expression") {
    const callee = node.field("function");

    return kindOf(callee) === "import" || isIdentifier(callee, "require")
      ? [stringValue(argsOf(node)[0])]
      : [];
  }

  const source = node.field("source");

  return source === null ? [] : [stringValue(source)];
};

/** Modules directly reached by the file; undefined means the targets cannot be bounded. */
export const referencedModules = (
  api: Awaited<ReturnType<typeof loadAstGrep>>,
  path: string,
  text: string,
  paths: ReadonlySet<string>
): ReadonlySet<string> | undefined => {
  const root = parse(api, { path, text });

  if (root.find({ rule: { kind: "ERROR" } }) !== null) return undefined;
  const modules = new Set<string>();
  const references = root.findAll({ rule: { any: MODULE_SYNTAX.map((kind) => ({ kind })) } });

  for (const specifier of references.flatMap(specifiersOf)) {
    const resolution = resolveImport(path, specifier, paths);

    if (resolution.kind === "outside") continue;

    if (resolution.kind === "resolved") {
      modules.add(resolution.path);
      continue;
    }

    if (resolution.candidates.length === 0) return undefined;

    for (const candidate of resolution.candidates) modules.add(candidate);
  }

  return modules;
};
