#!/usr/bin/env bun
/**
 * Builds `@polaris/command-completion` into `dist/` targeting the Desktop renderer (browser ESM)
 * with code splitting so each vendored command spec stays a lazy chunk.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";

const PACKAGE_ROOT = join(import.meta.dir, "..");

const DIST_DIR = join(PACKAGE_ROOT, "dist");

const main = async (): Promise<void> => {
  rmSync(DIST_DIR, { recursive: true, force: true });

  const result = await Bun.build({
    entrypoints: [join(PACKAGE_ROOT, "src", "index.ts")],
    outdir: DIST_DIR,
    target: "browser",
    format: "esm",
    splitting: true,
    minify: true,
    external: ["effect"],
  });

  if (!result.success) {
    const messages = result.logs.map((log) => log.message).join("\n");
    throw new Error(`Build failed:\n${messages}`);
  }

  let totalBytes = 0;
  let entryBytes = 0;

  for (const output of result.outputs) {
    const size = output.size;
    totalBytes += size;

    if (output.kind === "entry-point") entryBytes += size;
  }

  console.log(
    `Built ${result.outputs.length} ESM chunks (entry: ${(entryBytes / 1024).toFixed(1)} KiB, total with lazy specs: ${(totalBytes / 1024 / 1024).toFixed(2)} MiB)`
  );
};

await main();
