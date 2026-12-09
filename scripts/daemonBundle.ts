/**
 * How the compiled Daemon is bundled (ENG-752): minified, split into lazily parsed chunks, and
 * with a sourcemap Bun embeds (zstd) and applies to `Error.stack` itself, so a Self-Trace's
 * stack names `apps/daemon/src/…:line:column` rather than `/$bunfs/root/chunk-….js`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSourceMaps, diagnosticSources, trackedSources } from "./diagnosticsSources.ts";

/** Bun.build options every Daemon build shares, beside its entrypoints, target and defines. */
export const DAEMON_BUILD_OPTIONS = {
  minify: true,
  // Lazily imported commands and Harness drivers become separate chunks, parsed only
  // when imported: `serve` never parses the Claude Agent SDK, `bridge` not the Daemon.
  splitting: true,
  sourcemap: "linked",
} as const satisfies Partial<Bun.BuildConfig>;

/**
 * Bun.build with the cwd at `root`: Bun writes sourcemap paths relative to the cwd, so stacks
 * name repo-relative files, never the builder's home. The `.map` copies Bun also writes beside
 * the binary are removed; the binary carries its own.
 */
export const buildFromRoot = async (
  root: string,
  config: Bun.BuildConfig,
  inspect?: (maps: ReadonlyArray<Bun.BuildArtifact>) => Promise<void>
) => {
  const previous = process.cwd();
  process.chdir(root);

  try {
    const result = await Bun.build(config);

    const maps = result.outputs.filter(({ kind }) => kind === "sourcemap");

    try {
      if (result.success) await inspect?.(maps);
    } finally {
      for (const { path } of maps) rmSync(path, { force: true });
    }

    return result;
  } finally {
    process.chdir(previous);
  }
};

/** Embed exact build membership without changing the Daemon's single-file installation format. */
export const buildDaemonWithDiagnostics = async (
  root: string,
  config: Omit<Bun.BuildConfig, "compile"> & {
    readonly compile: Exclude<Bun.BuildConfig["compile"], boolean | string | undefined> & {
      readonly outfile: string;
    };
  },
  checkedIn = trackedSources(root)
) => {
  let sources: ReadonlyArray<string> = [];

  const collect = async (maps: ReadonlyArray<Bun.BuildArtifact>) =>
    diagnosticSources(await buildSourceMaps(maps, { root, app: "daemon", checkedIn }, "root"));

  const scratch = mkdtempSync(join(tmpdir(), "polaris-diagnostics-discovery-"));

  const discovery = await buildFromRoot(
    root,
    { ...config, compile: { ...config.compile, outfile: join(scratch, "polaris") } },
    async (maps) => {
      sources = await collect(maps);
    }
  ).finally(() => rmSync(scratch, { recursive: true, force: true }));

  if (!discovery.success) return { result: discovery, sources };
  const embedded = JSON.stringify(sources);

  const result = await buildFromRoot(
    root,
    {
      ...config,
      define: { ...config.define, POLARIS_DAEMON_CRASH_SOURCES: embedded },
    },
    async (maps) => {
      if (JSON.stringify(await collect(maps)) !== embedded) {
        throw new Error("Embedded Diagnostics manifest differs from the final Daemon's sources");
      }
    }
  );

  return { result, sources };
};
