import { lstatSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

interface WorktreeIdentity {
  readonly identity: string;
  readonly createdAtMs: number;
}

const PREFIX = "gitdir:";

/** Before V-107 an identity was the `.git` file's own device, inode and creation time. */
export const isFormerIdentity = (identity: string) => !identity.startsWith(PREFIX);

/**
 * A linked Worktree, by the administrative directory its `.git` file names: git writes `commondir`
 * there once, at `worktree add`. Rewriting `.git`, changing branch or remounting leaves it alone.
 */
export const observeWorktreeIdentity = (path: string): WorktreeIdentity | undefined => {
  try {
    const marker = join(path, ".git");

    if (!lstatSync(marker).isFile()) return undefined;
    const named = /^gitdir: (.+?)\r?\n?$/.exec(readFileSync(marker, "utf8"))?.[1];

    if (named === undefined) return undefined;
    const admin = resolve(path, named);
    const { mtimeNs } = statSync(join(admin, "commondir"), { bigint: true });

    return {
      identity: `${PREFIX}${basename(admin)}:${mtimeNs}`,
      createdAtMs: Number(mtimeNs / 1_000_000n),
    };
  } catch {
    return undefined;
  }
};
