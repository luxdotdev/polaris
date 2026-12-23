/**
 * The ways a module can load another at start-up that the import graph can't follow: a dynamic
 * import run by a top-level statement, `createRequire`, `import.meta.require`, and `require` of
 * anything but a literal. It reads formatted source, where a top-level statement starts its line.
 * What it can't see, such as a Layer that imports while it builds, `startup.ts` counts.
 */
import { join } from "node:path";
import { isDependency, type Graph } from "./graph.ts";

const HIDDEN_REQUIRE =
  /\bcreateRequire\s*\(|\bimport\.meta\.require\b|(?<![\w$.])require\s*\(\s*(?!["'])/;

const DYNAMIC_IMPORT = /(?<!\btypeof\s)(?<![\w$.])import\s*\(/;

/** Code after one of these runs when it is called, not when the module loads. */
const DEFERS = /=>|\bfunction\b/;

const TYPES = /^(?:export )?(?:declare |type |interface )/;

const COMMENT = /^\s*(?:\/\/|\/?\*)/;

const isEagerImport = (statement: string): boolean => {
  const at = statement.search(DYNAMIC_IMPORT);

  return at >= 0 && !TYPES.test(statement) && !DEFERS.test(statement.slice(0, at));
};

/** The first line of each statement in `source` that hides an import from the graph. */
export const hiddenImports = (source: string): ReadonlyArray<string> =>
  source
    .split("\n")
    .filter((line) => !COMMENT.test(line))
    .join("\n")
    .split(/\n(?=[\w@([])/)
    .filter((statement) => HIDDEN_REQUIRE.test(statement) || isEagerImport(statement))
    .map((statement) => statement.trim().split("\n")[0] ?? "");

/**
 * Polaris's own start-up modules that hide an import, as `path: statement`. `dispatcher` is left
 * out: the CLI dispatcher imports one command by design, and `startup.ts` counts that run.
 */
export const hiddenInGraph = async (
  root: string,
  graph: Graph,
  dispatcher?: string
): Promise<ReadonlyArray<string>> => {
  const modules = [...graph.parents.keys()].filter(
    (path) => path !== dispatcher && !isDependency(path) && /\.[cm]?[jt]sx?$/.test(path)
  );

  const found = await Promise.all(
    modules.map(async (path) =>
      hiddenImports(await Bun.file(join(root, path)).text()).map((line) => `${path}: ${line}`)
    )
  );

  return found.flat();
};
