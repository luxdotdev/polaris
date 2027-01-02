#!/usr/bin/env bun
/**
 * Adds Models that models.dev lists and the catalogue lacks, for `.github/workflows/models.yml`:
 *
 *   bun apps/site/scripts/models/update.ts [--body <file>]
 *
 * Edits the sources and writes the pull request's text to `--body`. Prints how many it added.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { addToArrivals, addToCatalogue, addToLabs, describeModels, newModels } from "./plan";

const root = join(import.meta.dir, "../../../..");

const { values } = parseArgs({ options: { body: { type: "string" } } });

const response = await fetch("https://models.dev/api.json", {
  signal: AbortSignal.timeout(30_000),
});

if (!response.ok) throw new Error(`models.dev: HTTP ${response.status}`);

const models = newModels(await response.text(), Date.now());

const edit = async (path: string, change: (source: string, added: typeof models) => string) => {
  const file = Bun.file(join(root, path));

  await Bun.write(file, change(await file.text(), models));
};

if (models.length > 0) {
  await edit("packages/protocol/src/modelCatalogue.ts", addToCatalogue);
  await edit("apps/site/lib/stats/labs.ts", addToLabs);
  await edit("apps/site/lib/stats/model-arrivals.ts", addToArrivals);

  if (values.body !== undefined) await Bun.write(values.body, describeModels(models));
}

console.log(models.length);
