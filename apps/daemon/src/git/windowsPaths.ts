/**
 * Path limits of Git for Windows that `core.longPaths` doesn't lift (ENG-335): named here
 * so Polaris can say them in its own words before git fails with its own.
 */
import { win32 } from "node:path";

/** The longest working tree, in characters, that git can enter and read back as its cwd. */
export const MAX_WORKING_TREE = 248;

/** The longest `GIT_DIR`, in UTF-8 bytes: `setup.c` refuses one past `PATH_MAX - 40`. */
export const MAX_GIT_DIR = 220;

/** Why git on `os` can't work in the working tree at `path`, or null when it can. */
export const workingTreeTooLong = (os: string, path: string): string | null =>
  os !== "win32" || path.length <= MAX_WORKING_TREE
    ? null
    : `the path is too long for git on Windows: ${path} has ${path.length} characters, and git takes at most ${MAX_WORKING_TREE}. Use a shorter path.`;

/** Why git on `os` can't add a worktree at `path` to the repository at `commonDir`, or null when it can. */
export const worktreeTooLong = (os: string, commonDir: string, path: string): string | null => {
  const tree = workingTreeTooLong(os, path);

  if (tree !== null || os !== "win32") return tree;

  const gitDir = win32.join(commonDir, "worktrees", win32.basename(path));
  const over = Buffer.byteLength(gitDir) - MAX_GIT_DIR;

  return over <= 0
    ? null
    : `the repository's path is too long for a Worktree with git on Windows: ${gitDir} is ${MAX_GIT_DIR + over} bytes, and git takes at most ${MAX_GIT_DIR}. Move the repository to a shorter path, or give the Worktree a name at least ${over} shorter.`;
};
