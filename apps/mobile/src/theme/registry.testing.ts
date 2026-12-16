/** Every `colourPairs.ts` under src, gathered for the contrast guard (theme/contrast.test.ts). */
import { Glob } from "bun";
import { join } from "node:path";
import type { ColourPair } from "./pairs.ts";

const SRC = join(import.meta.dir, "..");

/** The registries' files, so a test can check none is left out. */
export const REGISTRY_FILES: ReadonlyArray<string> = [
  ...new Glob("**/colourPairs.ts").scanSync(SRC),
].sort();

const modules = await Promise.all(
  REGISTRY_FILES.map(
    // SAFETY: a colourPairs.ts module's `…_PAIRS` exports are ColourPair lists by convention.
    async (file) => (await import(join(SRC, file))) as Record<string, ReadonlyArray<ColourPair>>
  )
);

export const REGISTRY: ReadonlyArray<ColourPair> = modules.flatMap((module) =>
  Object.entries(module).flatMap(([name, pairs]) => (name.endsWith("_PAIRS") ? pairs : []))
);
