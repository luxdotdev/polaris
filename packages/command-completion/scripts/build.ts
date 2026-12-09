#!/usr/bin/env bun
/**
 * Builds `@polaris/command-completion` into `dist/` targeting the Desktop renderer (browser ESM)
 * with code splitting so each vendored command spec stays a lazy chunk.
 */
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const PACKAGE_ROOT = join(import.meta.dir, "..");

const DIST_DIR = join(PACKAGE_ROOT, "dist");

const VENDOR_LICENSE = join(PACKAGE_ROOT, "vendor", "LICENSE");

const LEGAL_BANNER =
  "/*! Portions adapted from withfig/autocomplete and withfig/autocomplete-tools (MIT). See ./LICENSE.withfig for full notice. */";

export interface BuildSummary {
  readonly chunks: number;
  readonly entryBytes: number;
  readonly totalBytes: number;
  readonly licensePath: string;
}

export const buildPackage = async (outDir: string = DIST_DIR): Promise<BuildSummary> => {
  if (!existsSync(VENDOR_LICENSE)) {
    throw new Error(`Missing vendored MIT notice at ${VENDOR_LICENSE}`);
  }

  rmSync(outDir, { recursive: true, force: true });

  const result = await Bun.build({
    entrypoints: [join(PACKAGE_ROOT, "src", "index.ts")],
    outdir: outDir,
    target: "browser",
    format: "esm",
    splitting: true,
    minify: true,
    external: ["effect"],
    banner: LEGAL_BANNER,
  });

  if (!result.success) {
    const messages = result.logs.map((log) => log.message).join("\n");
    throw new Error(`Build failed:\n${messages}`);
  }

  const licensePath = join(outDir, "LICENSE.withfig");
  cpSync(VENDOR_LICENSE, licensePath);

  let totalBytes = 0;
  let entryBytes = 0;

  for (const output of result.outputs) {
    const size = output.size;
    totalBytes += size;

    if (output.kind === "entry-point") entryBytes += size;
  }

  return {
    chunks: result.outputs.length,
    entryBytes,
    totalBytes,
    licensePath,
  };
};

if (import.meta.main) {
  const { chunks, entryBytes, totalBytes } = await buildPackage();

  console.log(
    `Built ${chunks} ESM chunks (entry: ${(entryBytes / 1024).toFixed(1)} KiB, total with lazy specs: ${(totalBytes / 1024 / 1024).toFixed(2)} MiB)`
  );
}
