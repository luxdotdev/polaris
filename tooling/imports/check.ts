import { join, resolve } from "node:path";
import { mergeBase, withBase } from "./base.ts";
import budget from "./budget.json";
import { hiddenInGraph } from "./eager.ts";
import { addedSubtrees, count, largestCuts, readGraph, type Entry, type Graph } from "./graph.ts";

type Limits = ReturnType<typeof count>;

type Budget = Entry & Limits;

type Measurement = { name: string; budget: Budget; graph: Graph; counts: Limits };

const kinds = ["polaris", "dependencies"] as const;

function summary({ name, counts, budget }: Measurement): string {
  return `${name}: ${kinds.map((kind) => `${kind} ${counts[kind]} / ${budget[kind]}${counts[kind] > budget[kind] ? " (over limit)" : ""}`).join(", ")}`;
}

function report({ graph, budget }: Measurement) {
  console.log("Largest single static import cuts (source bytes):");

  for (const { from, to, polaris, dependencies, bytes } of largestCuts(graph, budget.entry)) {
    console.log(
      `  ${polaris} Polaris + ${dependencies} dependencies, ${bytes} B: ${from} -> ${to}`
    );
  }
}

async function explain(root: string, failures: Measurement[]) {
  const sha = mergeBase(root);

  if (!sha) {
    console.log("No merge base with main (or the PR base branch); new modules are unavailable.");

    return;
  }

  await withBase(root, sha, async (directory) => {
    for (const { name, budget, graph } of failures) {
      try {
        const base = await readGraph(directory, budget, { strictDeferred: false });
        const groups = addedSubtrees(graph, base);
        console.log(
          `${name}: ${groups.reduce((n, group) => n + group.paths.length, 0)} new modules since ${sha.slice(0, 12)}`
        );

        for (const { chain, paths } of groups) {
          console.log(`  ${chain.join(" -> ")}`);

          for (const path of paths) if (path !== chain.at(-1)) console.log(`    ${path}`);
        }
      } catch {
        console.log(`${name}: could not build the graph at merge base ${sha.slice(0, 12)}.`);
      }
    }
  });
}

function isOver({ counts, budget }: Measurement): boolean {
  return kinds.some((kind) => counts[kind] > budget[kind]);
}

async function lowerBudget(measurements: Measurement[]) {
  if (!measurements.some(({ counts, budget }) => kinds.some((kind) => counts[kind] < budget[kind])))
    return;

  const next = Object.fromEntries(
    measurements.map(({ name, counts, budget }) => [
      name,
      {
        ...budget,
        polaris: Math.min(counts.polaris, budget.polaris),
        dependencies: Math.min(counts.dependencies, budget.dependencies),
      },
    ])
  );

  await Bun.write(join(import.meta.dir, "budget.json"), `${JSON.stringify(next, null, 2)}\n`);
  console.log("Lowered limits in tooling/imports/budget.json.");
}

async function main(args: string[]): Promise<number> {
  const [mode] = args;

  if (args.length > 1 || (mode !== undefined && mode !== "--report" && mode !== "--update")) {
    console.error("Usage: bun tooling/imports/check.ts [--report | --update]");

    return 2;
  }

  const root = resolve(import.meta.dir, "../..");

  const measurements = await Promise.all(
    Object.entries(budget)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(async ([name, budget]) => {
        const graph = await readGraph(root, budget);

        return { name, budget, graph, counts: count(graph) };
      })
  );

  for (const measurement of measurements) console.log(summary(measurement));

  if (mode === "--report") {
    for (const measurement of measurements) report(measurement);

    return 0;
  }

  if (mode === "--update") await lowerBudget(measurements);

  const hidden = await Promise.all(
    measurements.map(({ budget, graph }) => hiddenInGraph(root, graph, budget.bootstrap))
  );

  const forms = [...new Set(hidden.flat())];

  if (forms.length > 0) {
    console.log("Start-up modules load others in a way this check can't count:");

    for (const form of forms) console.log(`  ${form}`);
    console.log("Use a static import, or import() inside a function that runs on first use.");
  }

  const failures = measurements.filter(isOver);

  if (failures.length === 0) return forms.length > 0 ? 1 : 0;

  try {
    await explain(root, failures);
  } catch (error) {
    console.log(`Could not compare with the merge base: ${String(error)}.`);
  }

  console.log(
    "For work not needed at startup, load it on first use (see apps/daemon/src/transport/lazy*.ts)."
  );

  return 1;
}

process.exitCode = await main(process.argv.slice(2));
