import { open, readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { gitText } from "../../git/git.ts";

/** Where an index's first entry holds its file's device: after the header and two timestamps. */
const DEVICE_AT = 28;

const HEAD_BYTES = DEVICE_AT + 4;

/** The device the first file in a git index was on, or null when git recorded none. */
const deviceIn = async (index: string) => {
  const file = await open(index);

  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);

    if (bytesRead < HEAD_BYTES || buffer.toString("latin1", 0, 4) !== "DIRC") return null;

    // No entries, or Git for Windows, which writes 0.
    return buffer.readUInt32BE(8) === 0 ? null : buffer.readUInt32BE(DEVICE_AT) || null;
  } finally {
    await file.close();
  }
};

/** Git's own directory for each linked worktree of `repoPath`, by the path git lists it at. */
const adminDirs = async (repoPath: string) => {
  const args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
  const worktrees = join(await gitText(repoPath, args), "worktrees");
  const dirs = new Map<string, string>();

  for (const name of await readdir(worktrees)) {
    const dir = join(worktrees, name);

    try {
      const gitdir = (await readFile(join(dir, "gitdir"), "utf8")).trim();
      dirs.set(dirname(resolve(dir, gitdir)), dir);
    } catch {
      // Not a worktree's directory, or one removed since the listing.
    }
  }

  return dirs;
};

/** The device a listed worktree's files were on when git last wrote its index; null if unknown. */
export type DeviceOf = (repoPath: string, path: string) => Promise<number | null>;

/** `DeviceOf` for one run, which reads each repository's registry once. */
export const worktreeDevices = (): DeviceOf => {
  const repos = new Map<string, ReadonlyMap<string, string>>();

  return async (repoPath, path) => {
    try {
      const dirs = repos.get(repoPath) ?? (await adminDirs(repoPath));
      repos.set(repoPath, dirs);
      const dir = dirs.get(path);

      return dir === undefined ? null : await deviceIn(join(dir, "index"));
    } catch {
      return null;
    }
  };
};
