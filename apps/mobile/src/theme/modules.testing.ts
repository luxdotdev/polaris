/** Finds, for the colour guards, the file in src that defines each name a component imports. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

export const SRC = join(import.meta.dir, "..");

/** Each named import from a file in src. */
const IMPORT = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"(\.[^"]+)"/g;

const sources = new Map<string, string>();

export const sourceOf = (file: string): string => {
  const known = sources.get(file);

  if (known !== undefined) return known;

  const source = readFileSync(join(SRC, file), "utf8");

  sources.set(file, source);

  return source;
};

const resolveModule = (from: string, specifier: string): string | null => {
  const base = join(dirname(from), specifier);
  const candidates = [base, `${base}.tsx`, `${base}.ts`, `${base}/index.ts`, `${base}/index.tsx`];
  const hit = candidates.find((path) => /\.tsx?$/.test(path) && existsSync(join(SRC, path)));

  return hit === undefined ? null : relative(SRC, join(SRC, hit));
};

/** The file that defines `name` as exported by `module`, through any barrels. */
export const definingFile = (module: string, name: string, depth = 0): string | null => {
  const source = sourceOf(module);

  if (new RegExp(`export (?:const|function) ${name}\\b`).test(source)) return module;

  if (depth > 4) return null;

  for (const [, names = "", specifier = ""] of source.matchAll(
    /export\s+\{([^}]*)\}\s+from\s+"(\.[^"]+)"/g
  )) {
    const listed = names.split(",").some((part) => part.trim().replace(/^type\s+/, "") === name);
    const target = listed ? resolveModule(module, specifier) : null;

    if (target !== null) return definingFile(target, name, depth + 1);
  }

  return null;
};

export interface Imported {
  /** The name the importing file calls it by. */
  readonly local: string;
  /** Its name where it is defined, in `file`. */
  readonly name: string;
  readonly file: string;
}

/** Every name `file` imports from src, traced to where it is defined. */
export const importsOf = (file: string): ReadonlyArray<Imported> =>
  [...sourceOf(file).matchAll(IMPORT)].flatMap(([, names = "", specifier = ""]) => {
    const module = resolveModule(file, specifier);

    if (module === null) return [];

    return names.split(",").flatMap((part) => {
      const [name = "", local = name] = part
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/);

      const defined = name === "" ? null : definingFile(module, name);

      return defined === null ? [] : [{ local, name, file: defined }];
    });
  });
