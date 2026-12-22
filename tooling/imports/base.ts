import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

function git(cwd: string, args: string[]) {
  return Bun.spawnSync(["git", ...args], { cwd });
}

export function mergeBase(root: string): string | undefined {
  const branch = process.env.GITHUB_BASE_REF || "main";

  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) {
    const result = git(root, ["merge-base", "HEAD", ref]);

    if (result.success) return result.stdout.toString().trim();
  }

  return undefined;
}

function unpack(root: string, sha: string, directory: string) {
  const archive = join(directory, "base.tar");

  if (!git(root, ["archive", "--output", archive, sha]).success) {
    throw new Error("could not archive the merge base");
  }

  const result = Bun.spawnSync(["tar", "-xf", archive, "-C", directory]);

  if (!result.success) throw new Error("could not unpack the merge base");

  return rm(archive);
}

async function prepare(root: string, directory: string) {
  if (await Bun.file(join(directory, "bun.lock")).exists()) {
    const result = await Bun.spawn(
      [
        process.execPath,
        "install",
        "--frozen-lockfile",
        "--offline",
        "--ignore-scripts",
        "--no-progress",
      ],
      { cwd: directory, stdout: "ignore", stderr: "ignore" }
    ).exited;

    if (result !== 0)
      throw new Error("merge-base dependencies are not available in Bun's offline cache");
  }

  // The generated docs bundle is a single text input, with no imports of its own.
  const asset = "packages/docs/dist/docs-bundle.json";
  const source = join(root, asset);

  if (await Bun.file(source).exists()) {
    const destination = join(directory, asset);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }
}

export async function withBase<T>(
  root: string,
  sha: string,
  read: (directory: string) => Promise<T>
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "polaris-imports-"));

  try {
    await unpack(root, sha, directory);
    await prepare(root, directory);

    return await read(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
