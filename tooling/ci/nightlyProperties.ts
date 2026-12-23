import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");

const watchdog = join(root, "tooling/test/watchdog.ts");

const git = Bun.spawnSync(
  [
    "git",
    "ls-files",
    "-z",
    "--",
    "*.prop.test.ts",
    "*.prop.test.tsx",
    "*.prop.slow.test.ts",
    "*.prop.slow.test.tsx",
  ],
  { cwd: root, stderr: "inherit" }
);

if (git.exitCode !== 0) process.exit(git.exitCode ?? 1);

// Run from each owning package so Bun loads that workspace's test preloads.
const workspaceOf = (file: string): string => {
  const dir = dirname(file);

  return dir === root || existsSync(join(dir, "package.json")) ? dir : workspaceOf(dir);
};

const groups = new Map<string, Array<string>>();

for (const path of git.stdout.toString().split("\0").filter(Boolean)) {
  const file = join(root, path);
  const workspace = workspaceOf(file);
  const files = groups.get(workspace) ?? [];

  files.push(`./${relative(workspace, file)}`);
  groups.set(workspace, files);
}

let failed = false;

for (const [cwd, files] of groups) {
  console.log(`Tear properties: ${relative(root, cwd) || "."} (${files.length} files)`);

  const run = Bun.spawnSync(
    [process.execPath, watchdog, "--bun-only", "--parallel=2", "--timeout=900000", ...files],
    { cwd, stdout: "inherit", stderr: "inherit" }
  );

  if (run.exitCode !== 0) failed = true;
}

process.exitCode = failed ? 1 : 0;
