import { lstatSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

interface WorktreeIdentity {
  readonly identity: string;
  /** The identity Sweeps of this Worktree carry from before V-549, unless `commondir` was touched. */
  readonly earlierIdentity: string;
  readonly createdAtMs: number;
}

/** What the file system says of a Worktree's administrative directory. */
interface AdminFacts {
  readonly name: string;
  readonly ino: bigint;
  /** 0 where the file system keeps none, such as ext4 with 128-byte inodes. */
  readonly birthtimeNs: bigint;
  readonly commondirMtimeNs: bigint;
}

const PREFIX = "admin:";

/** An identity from before V-549 (`commondir`'s mtime) or V-107 (the `.git` file's own facts). */
export const isEarlierIdentity = (identity: string) => !identity.startsWith(PREFIX);

/**
 * macOS and Windows never give a removed directory's inode to the next one, and an ordinary
 * `touch` can move a creation time there. Linux reuses inodes but fixes the creation time.
 */
const instanceOf = (facts: AdminFacts, platform: NodeJS.Platform) => {
  if (facts.ino !== 0n && (platform === "darwin" || platform === "win32")) return `${facts.ino}`;

  return facts.birthtimeNs === 0n
    ? `${facts.ino}:m${facts.commondirMtimeNs}`
    : `${facts.ino}:${facts.birthtimeNs}`;
};

/** Windows can give a directory made again under its old name the old creation time. */
const createdAtNs = (facts: AdminFacts, platform: NodeJS.Platform) =>
  platform === "win32" || facts.birthtimeNs === 0n ? facts.commondirMtimeNs : facts.birthtimeNs;

export const worktreeIdentity = (
  facts: AdminFacts,
  platform: NodeJS.Platform
): WorktreeIdentity => ({
  identity: `${PREFIX}${facts.name}:${instanceOf(facts, platform)}`,
  earlierIdentity: `gitdir:${facts.name}:${facts.commondirMtimeNs}`,
  createdAtMs: Number(createdAtNs(facts, platform) / 1_000_000n),
});

/**
 * A linked Worktree, by the administrative directory its `.git` file names, which git makes once,
 * at `worktree add` (ADR 0129). Writing files there, rewriting `.git`, changing branch or
 * remounting leaves the identity alone.
 */
export const observeWorktreeIdentity = (path: string): WorktreeIdentity | undefined => {
  try {
    const marker = join(path, ".git");

    if (!lstatSync(marker).isFile()) return undefined;
    const named = /^gitdir: (.+?)\r?\n?$/.exec(readFileSync(marker, "utf8"))?.[1];

    if (named === undefined) return undefined;
    const admin = resolve(path, named);
    const { mtimeNs } = statSync(join(admin, "commondir"), { bigint: true });
    const { ino, birthtimeNs } = statSync(admin, { bigint: true });

    return worktreeIdentity(
      { name: basename(admin), ino, birthtimeNs, commondirMtimeNs: mtimeNs },
      process.platform
    );
  } catch {
    return undefined;
  }
};
