#!/usr/bin/env bun
/**
 * Compiles pinned `withfig/autocomplete` TypeScript specs into lazy per-command ES modules.
 *
 *   bun scripts/vendor.ts --from /tmp/withfig-autocomplete
 *   bun scripts/vendor.ts   (clones pinned commit into a temporary directory)
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BunPlugin } from "bun";
import { VENDORED_COMMANDS, WITHFIG_COMMIT, WITHFIG_REPO } from "./spec-list.ts";

const PACKAGE_ROOT = join(import.meta.dir, "..");

const VENDOR_DIR = join(PACKAGE_ROOT, "vendor");

const SPECS_DIR = join(VENDOR_DIR, "specs");

const LOADERS_PATH = join(PACKAGE_ROOT, "src", "specLoaders.ts");

const HEADER = `// Portions adapted from withfig/autocomplete@${WITHFIG_COMMIT} (MIT)\n`;

const parseFromArg = (argv: ReadonlyArray<string>): string | null => {
  const idx = argv.indexOf("--from");

  return idx >= 0 ? (argv[idx + 1] ?? null) : null;
};

const runGit = (args: ReadonlyArray<string>, cwd: string): string => {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });

  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }

  return result.stdout.trim();
};

interface PreparedRepo {
  readonly dir: string;
  readonly cleanup: boolean;
}

/**
 * Verify that `fromPath` is a clean git repository root checked out at `expectedCommit`,
 * refusing modified, staged, untracked, or ignored files under `src/` or `LICENSE`.
 */
export const assertCleanPinnedRepo = (
  fromPath: string,
  expectedCommit: string = WITHFIG_COMMIT
): void => {
  const topLevel = runGit(["rev-parse", "--show-toplevel"], fromPath);

  if (realpathSync(topLevel) !== realpathSync(fromPath)) {
    throw new Error(`Expected git repository root at ${fromPath}, found ${topLevel}`);
  }

  const head = runGit(["rev-parse", "HEAD"], fromPath);

  if (head !== expectedCommit) {
    throw new Error(`Expected ${expectedCommit} in ${fromPath}, found ${head}`);
  }

  const dirty = runGit(["status", "--porcelain=v1", "--untracked-files=all"], fromPath);

  if (dirty.length > 0) {
    throw new Error(`Refusing dirty source checkout at ${fromPath}:\n${dirty}`);
  }

  const ignored = runGit(
    ["status", "--porcelain=v1", "--ignored=matching", "--", "LICENSE", "src"],
    fromPath
  );

  if (ignored.length > 0) {
    throw new Error(`Refusing ignored files under LICENSE or src/ in ${fromPath}:\n${ignored}`);
  }
};

const prepareSourceRepo = (fromPath: string | null): PreparedRepo => {
  if (fromPath !== null) {
    assertCleanPinnedRepo(fromPath, WITHFIG_COMMIT);

    return { dir: fromPath, cleanup: false };
  }

  const dir = mkdtempSync(join(tmpdir(), "withfig-autocomplete-"));
  runGit(["init"], dir);
  runGit(["remote", "add", "origin", WITHFIG_REPO], dir);
  runGit(["fetch", "--depth", "1", "origin", WITHFIG_COMMIT], dir);
  runGit(["checkout", "FETCH_HEAD"], dir);
  assertCleanPinnedRepo(dir, WITHFIG_COMMIT);

  return { dir, cleanup: true };
};

const createRedirectPlugin = (): BunPlugin => ({
  name: "polaris-fig-runtime-redirect",
  setup(build) {
    build.onResolve({ filter: /^(@fig\/autocomplete-generators|strip-json-comments)$/ }, () => ({
      path: "../../src/figGenerators.ts",
      external: true,
    }));

    // Unused accidental imports in upstream specs (e.g. nc.ts, mongosh.ts, simctl.ts).
    build.onResolve({ filter: /^(typescript|node:test)$/ }, (args) => ({
      path: args.path,
      namespace: "unused-stub",
    }));

    build.onLoad({ filter: /.*/, namespace: "unused-stub" }, () => ({
      contents:
        "export default {}; export const describe = () => {}; export const isVariableDeclaration = () => false; export const decodedTextSpanIntersectsWith = () => false;",
      loader: "js",
    }));
  },
});

interface CompileSummary {
  readonly files: number;
  readonly bytes: number;
}

const compileAllSpecs = async (
  sourceDir: string,
  commands: ReadonlyArray<string>
): Promise<CompileSummary> => {
  const entrypoints = commands.map((cmd) => {
    const relPath = `src/${cmd}.ts`;
    const entry = join(sourceDir, relPath);

    if (!existsSync(entry)) throw new Error(`Missing upstream spec: ${entry}`);

    runGit(["ls-files", "--error-unmatch", relPath], sourceDir);

    return entry;
  });

  rmSync(SPECS_DIR, { recursive: true, force: true });
  mkdirSync(SPECS_DIR, { recursive: true });

  const built = await Bun.build({
    entrypoints,
    outdir: SPECS_DIR,
    target: "browser",
    format: "esm",
    splitting: true,
    minify: true,
    naming: {
      entry: "[name].mjs",
      chunk: "_chunk-[hash].mjs",
    },
    plugins: [createRedirectPlugin()],
  });

  if (!built.success) {
    const messages = built.logs.map((log) => log.message).join("\n");
    throw new Error(`Failed to compile specs:\n${messages}`);
  }

  let totalBytes = 0;
  const emitted = readdirSync(SPECS_DIR).filter((name) => name.endsWith(".mjs"));

  for (const file of emitted) {
    const filePath = join(SPECS_DIR, file);
    const body = readFileSync(filePath, "utf8");

    if (/\bfrom\s*["']node:/.test(body) || /\brequire\s*\(\s*["']node:/.test(body)) {
      throw new Error(`Unexpected Node import in ${file}`);
    }

    const withHeader = `${HEADER}${body}`;
    writeFileSync(filePath, withHeader);
    totalBytes += Buffer.byteLength(withHeader, "utf8");
  }

  return { files: emitted.length, bytes: totalBytes };
};

const writeSpecLoaders = (commands: ReadonlyArray<string>): void => {
  const lines = [
    "// Generated by scripts/vendor.ts — do not edit by hand.",
    `// Source: withfig/autocomplete@${WITHFIG_COMMIT} (MIT)`,
    'import type { FigSpec } from "./figTypes.ts";',
    "",
    "export interface SpecModule {",
    "  readonly default: FigSpec;",
    "}",
    "",
    "export type SpecLoader = () => Promise<SpecModule>;",
    "",
    "export const SPEC_LOADERS = {",
    ...commands.map((cmd) => {
      const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(cmd) ? cmd : `"${cmd}"`;

      return `  ${key}: () => import("../vendor/specs/${cmd}.mjs"),`;
    }),
    "} satisfies Record<string, SpecLoader>;",
    "",
  ];

  writeFileSync(LOADERS_PATH, lines.join("\n"));
};

const main = async (): Promise<void> => {
  const { dir, cleanup } = prepareSourceRepo(parseFromArg(process.argv.slice(2)));

  try {
    runGit(["ls-files", "--error-unmatch", "LICENSE"], dir);
    mkdirSync(VENDOR_DIR, { recursive: true });
    writeFileSync(join(VENDOR_DIR, "LICENSE"), readFileSync(join(dir, "LICENSE"), "utf8"));

    const sorted = [...new Set(VENDORED_COMMANDS)].sort((a, b) => a.localeCompare(b));
    const { files, bytes } = await compileAllSpecs(dir, sorted);

    writeSpecLoaders(sorted);

    console.log(
      `Vendored ${sorted.length} specs (${files} ES modules) from withfig/autocomplete@${WITHFIG_COMMIT.slice(0, 7)}: ${(bytes / 1024 / 1024).toFixed(2)} MiB (${bytes} bytes)`
    );
  } finally {
    if (cleanup) rmSync(dir, { recursive: true, force: true });
  }
};

if (import.meta.main) await main();
