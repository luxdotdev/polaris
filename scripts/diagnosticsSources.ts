import { realpathSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { Schema } from "effect";
import { crashSourceLocation } from "../packages/telemetry/src/crashSources.ts";

const decodeBundleMap = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      sources: Schema.Array(Schema.String),
      sourceRoot: Schema.optionalKey(Schema.String),
      mappings: Schema.String,
      names: Schema.Array(Schema.String),
    })
  )
);

export const diagnosticsMapName = (bundle: string) => `${bundle}.diagnostics.json`;

export const trackedSources = (root: string) => {
  const git = Bun.spawnSync(
    ["git", "ls-tree", "-r", "--name-only", "-z", "HEAD", "--", "apps", "packages"],
    { cwd: root, stderr: "inherit" }
  );

  if (git.exitCode !== 0) throw new Error("Cannot read the checked-in diagnostics sources");

  return new Set(git.stdout.toString().split("\0"));
};

export interface BundleSourceRoot {
  readonly root: string;
  readonly sourceBase: string;
  readonly checkedIn: ReadonlySet<string>;
  readonly app: "daemon" | "desktop";
}

const publicSource = (source: string, { root, sourceBase, checkedIn, app }: BundleSourceRoot) => {
  // Bun emits filesystem paths. URLs and virtual module IDs are not build source files.
  if (source.includes(":") && !/^[A-Za-z]:[\\/]/.test(source)) return "";
  const absolute = resolve(sourceBase, source);
  const path = relative(root, absolute).split(sep).join("/");

  if (!checkedIn.has(path) || crashSourceLocation(path) === null) return "";

  if (!path.startsWith(`apps/${app}/src/`) && !path.startsWith("packages/")) return "";

  // A checkout symlink must not make a public name stand for a different physical file.
  try {
    return realpathSync(absolute) === absolute ? path : "";
  } catch {
    return "";
  }
};

/** Preserve source indexes (including external slots) so generated coordinates remain valid. */
export const diagnosticSourceMap = (raw: string, options: BundleSourceRoot) => {
  const map = decodeBundleMap(raw);

  if (map.sourceRoot !== undefined && map.sourceRoot !== "") {
    throw new Error("Unexpected sourceRoot in Polaris bundle sourcemap");
  }

  return {
    version: 3,
    sources: map.sources.map((source) => publicSource(source, options)),
    names: map.names.map(() => ""),
    mappings: map.mappings,
  };
};

export const buildSourceMaps = async (
  outputs: ReadonlyArray<Bun.BuildArtifact>,
  options: Omit<BundleSourceRoot, "sourceBase">,
  base: "root" | "map"
) => {
  const maps = outputs.filter(({ kind }) => kind === "sourcemap");

  if (maps.length === 0) throw new Error(`No sourcemaps emitted for ${options.app} Diagnostics`);

  return Promise.all(
    maps.map(async (map) => ({
      path: map.path,
      map: diagnosticSourceMap(await map.text(), {
        ...options,
        sourceBase: base === "root" ? options.root : dirname(map.path),
      }),
    }))
  );
};

export const diagnosticSources = (
  maps: ReadonlyArray<{ readonly map: { readonly sources: ReadonlyArray<string> } }>
) => {
  const sources = [...new Set(maps.flatMap(({ map }) => map.sources).filter(Boolean))].sort();

  if (sources.length === 0) throw new Error("The Diagnostics source manifest is empty");

  return sources;
};
