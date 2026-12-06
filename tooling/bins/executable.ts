import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { Schema } from "effect";

const Manifest = Schema.Struct({
  name: Schema.optional(Schema.String),
  bin: Schema.optional(Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)])),
});

const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest));

export interface BinTarget {
  readonly manifest: string;
  readonly name: string;
  readonly path: string;
}

/** Every `bin` target of a package.json at repo path `manifest`, as repo paths. */
export const binTargets = (manifest: string, text: string): ReadonlyArray<BinTarget> => {
  const { name, bin } = decodeManifest(text);

  if (bin === undefined) return [];

  const entries = Schema.is(Schema.String)(bin)
    ? [[name ?? "", bin] as const]
    : Object.entries(bin);

  return entries.map(([binName, target]) => ({
    manifest,
    name: binName,
    path: normalize(join(dirname(manifest), target)).replaceAll("\\", "/"),
  }));
};

/** Parses `git ls-files -s` output into repo path → mode. */
export const indexModes = (lsFiles: string): ReadonlyMap<string, string> =>
  new Map(
    lsFiles
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => {
        const [meta = "", path = ""] = line.split("\t");

        return [path, meta.split(" ")[0] ?? ""] as const;
      })
  );

/** The bin targets git doesn't track as 100755; Bun chmods them on install, dirtying the tree. */
export const nonExecutableBins = (
  targets: ReadonlyArray<BinTarget>,
  modes: ReadonlyMap<string, string>
): ReadonlyArray<BinTarget & { readonly mode: string }> =>
  targets.flatMap((target) => {
    const mode = modes.get(target.path) ?? "untracked";

    return mode === "100755" ? [] : [{ ...target, mode }];
  });

const git = (root: string, args: ReadonlyArray<string>): string => {
  const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });

  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);

  return result.stdout.toString();
};

/** Checks every tracked package.json in the repo at `root` against git's index. */
export const checkRepo = (root: string) => {
  const manifests = git(root, ["ls-files", "--", "package.json", "*/package.json"])
    .split("\n")
    .filter((path) => path.length > 0);

  const targets = manifests.flatMap((manifest) =>
    binTargets(manifest, readFileSync(join(root, manifest), "utf8"))
  );

  const modes = indexModes(git(root, ["ls-files", "-s", "--", ...targets.map((t) => t.path)]));

  return { targets, failing: nonExecutableBins(targets, modes) };
};
