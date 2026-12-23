#!/usr/bin/env bun
/**
 * Whether a change touches what `scripts/build-daemon.ts` is built from: prints `true` when stdin
 * names one of the files it reaches by relative imports. CI's Scope job runs it before any install,
 * so packages are left alone; a workspace package's own change is Turborepo's to report.
 *
 *   git diff --name-only HEAD^1 HEAD | bun tooling/ci/buildInputs.ts
 */
import { readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");

const LOADERS = { ".ts": "ts", ".tsx": "tsx", ".js": "js", ".mjs": "js", ".jsx": "jsx" } as const;

const isScript = (extension: string): extension is keyof typeof LOADERS => extension in LOADERS;

const relativeImports = (path: string): ReadonlyArray<string> => {
  const extension = extname(path);

  if (!isScript(extension)) return [];

  // The transpiler refuses a shebang line.
  const source = readFileSync(path, "utf8").replace(/^#!.*/, "");

  return new Bun.Transpiler({ loader: LOADERS[extension] })
    .scanImports(source)
    .flatMap((edge) =>
      /^\.{1,2}\//.test(edge.path) ? [Bun.resolveSync(edge.path, dirname(path))] : []
    );
};

/** The repository paths `entry` reaches by relative imports, itself included. */
export const buildInputs = (
  entry = "scripts/build-daemon.ts",
  root = ROOT
): ReadonlySet<string> => {
  const found = new Set([join(root, entry)]);

  // Set iteration also visits files appended during the walk.
  for (const path of found) for (const next of relativeImports(path)) found.add(next);

  return new Set([...found].map((path) => relative(root, path).split(sep).join("/")));
};

if (import.meta.main) {
  const inputs = buildInputs();
  const changed = (await Bun.stdin.text()).split("\n");
  console.log(changed.some((path) => inputs.has(path)));
}
