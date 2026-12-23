import { realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

type DeferredEdge = { from: string; to: string; why: string };

export type Entry = { entry: string; bootstrap?: string; deferred?: readonly DeferredEdge[] };

type Module = { bytes: number; imports: string[] };

export type Graph = {
  root: string;
  modules: Map<string, Module>;
  parents: Map<string, string | null>;
};

export const isDependency = (path: string): boolean => /(^|\/)node_modules\//.test(path);

function walk(modules: Map<string, Module>, root: string, cut?: readonly [string, string]) {
  const parents = new Map<string, string | null>([[root, null]]);

  // Map iteration also visits entries appended during the breadth-first walk.
  for (const [from] of parents) {
    for (const to of modules.get(from)?.imports ?? []) {
      if (parents.has(to) || (from === cut?.[0] && to === cut[1])) continue;
      parents.set(to, from);
    }
  }

  return parents;
}

function skipDeferred(
  modules: Map<string, Module>,
  required: Map<string, Set<string>>,
  deferred: readonly DeferredEdge[],
  strict: boolean
) {
  for (const { from, to, why } of deferred) {
    if (!why.trim()) throw new Error(`Deferred edge needs a reason: ${from} -> ${to}`);
    const module = modules.get(from);

    if (!module || !required.get(from)?.has(to) || !module.imports.includes(to)) {
      if (strict) throw new Error(`Deferred require edge no longer exists: ${from} -> ${to}`);
      continue;
    }

    module.imports = module.imports.filter((path) => path !== to);
  }
}

export async function readGraph(
  directory: string,
  { entry, bootstrap, deferred = [] }: Entry,
  { strictDeferred = true } = {}
): Promise<Graph> {
  const { metafile } = await Bun.build({
    root: directory,
    entrypoints: [join(directory, entry)],
    target: "bun",
    env: "disable",
    define: { "process.env.NODE_ENV": '"production"' },
    // The docs bundle is a build output with no imports; a checkout may not have built it.
    external: ["*.node", "*/packages/docs/dist/docs-bundle.json"],
    // Measure what Bun can load from source, not what survives bundle dead-code elimination.
    treeShaking: false,
    ignoreDCEAnnotations: true,
    metafile: true,
  });

  if (!metafile) throw new Error("Bun did not report a build metafile");
  const root = await realpath(directory);
  const normalize = (path: string) => relative(root, resolve(path)).split(sep).join("/");
  const modules = new Map<string, Module>();
  const required = new Map<string, Set<string>>();
  const review = new Set(deferred.map(({ from }) => from));

  for (const [path, input] of Object.entries(metafile.inputs)) {
    const from = normalize(path);

    const imports = input.imports.filter(
      (edge) =>
        !edge.external &&
        edge.kind !== "dynamic-import" &&
        Object.hasOwn(metafile.inputs, edge.path)
    );

    if (review.has(from)) {
      const targets = new Set(imports.filter((e) => e.kind === "require-call").map((e) => e.path));

      for (const edge of imports) if (edge.kind !== "require-call") targets.delete(edge.path);
      required.set(from, new Set([...targets].map(normalize)));
    }

    modules.set(from, {
      bytes: input.bytes,
      imports: imports.map((e) => normalize(e.path)).sort(),
    });
  }

  skipDeferred(modules, required, deferred, strictDeferred);

  if (!modules.has(entry)) throw new Error(`Bun did not report an input for ${entry}`);

  if (bootstrap === undefined) return { root: entry, modules, parents: walk(modules, entry) };
  // This command explicitly takes one dynamic branch of the CLI dispatcher, not all of them.
  const file = Bun.file(join(directory, bootstrap));

  if (!(await file.exists())) throw new Error(`Missing CLI bootstrap ${bootstrap}`);
  modules.set(bootstrap, { bytes: file.size, imports: [entry] });

  return { root: bootstrap, modules, parents: walk(modules, bootstrap) };
}

export function count({ parents }: Graph) {
  const dependencies = [...parents.keys()].filter(isDependency).length;

  return { polaris: parents.size - dependencies, dependencies };
}

export function addedSubtrees(graph: Graph, base: Graph) {
  const roots = new Map<string, string>();
  const groups = new Map<string, string[]>();

  for (const [path, parent] of graph.parents) {
    if (base.parents.has(path)) continue;
    const root = (parent === null ? undefined : roots.get(parent)) ?? path;
    roots.set(path, root);
    const group = groups.get(root);

    if (group) group.push(path);
    else groups.set(root, [path]);
  }

  return [...groups].map(([root, paths]) => {
    const chain = [root];

    for (let parent = graph.parents.get(root); parent != null; parent = graph.parents.get(parent)) {
      chain.push(parent);
    }

    return { chain: chain.reverse(), paths: paths.sort() };
  });
}

type Cut = { from: string; to: string; polaris: number; dependencies: number; bytes: number };

function cutSize(graph: Graph, from: string, to: string): Cut {
  const kept = walk(graph.modules, graph.root, [from, to]);
  const cut = { from, to, polaris: 0, dependencies: 0, bytes: 0 };

  for (const path of graph.parents.keys()) {
    if (kept.has(path)) continue;

    if (isDependency(path)) cut.dependencies++;
    else cut.polaris++;
    cut.bytes += graph.modules.get(path)?.bytes ?? 0;
  }

  return cut;
}

export function largestCuts(graph: Graph, entry: string, limit = 10): Cut[] {
  const cuts: Cut[] = [];

  for (const from of graph.parents.keys()) {
    const imports = graph.modules.get(from)?.imports ?? [];

    for (const [index, to] of imports.entries()) {
      if (from === graph.root && to === entry) continue;

      if (to === imports[index - 1] || to === imports[index + 1]) continue;

      if (graph.parents.get(to) !== from) continue;
      cuts.push(cutSize(graph, from, to));
    }
  }

  return cuts
    .filter(({ polaris, dependencies }) => polaris + dependencies > 0)
    .sort((a, b) => b.polaris + b.dependencies - a.polaris - a.dependencies || b.bytes - a.bytes)
    .slice(0, limit);
}
