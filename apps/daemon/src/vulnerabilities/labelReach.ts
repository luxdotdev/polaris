import type { SgNode } from "@ast-grep/napi";
import { posix } from "node:path";
import { named } from "../exposure/routes/ast.ts";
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

const resolveImport = (from: string, specifier: string | undefined, paths: Modes): Resolution => {
  if (specifier === undefined) return { kind: "uncertain", candidates: [] };

  if (!relative(specifier)) return { kind: "outside" };
  const raw = `${posix.dirname(from)}/${specifier}`;
  const candidates = candidatePaths(posix.normalize(raw));

  if (throughSymlink(paths, raw) || candidates.some((path) => throughSymlink(paths, path)))
    return { kind: "uncertain", candidates: [] };
  const tracked = candidates.filter((path) => paths.has(path));

  if (tracked.some((path) => !regularMode(paths.get(path))))
    return { kind: "uncertain", candidates: [] };
  const [only, ...others] = tracked;

  return only !== undefined && others.length === 0
    ? { kind: "resolved", path: only }
    : { kind: "uncertain", candidates: tracked };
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
  const modules = new Set<string>();

  for (const literal of root.findAll({ rule: { kind: "string" } })) {
    const resolution = resolveImport(path, stringValue(literal), paths);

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
