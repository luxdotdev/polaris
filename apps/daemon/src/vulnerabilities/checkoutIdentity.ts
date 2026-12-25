import { lstatSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

interface WorktreeIdentity {
  readonly identity: string;
  /** The identity Sweeps of this Worktree carry from before V-549, unless `commondir` was touched. */
  readonly earlierIdentity: string | undefined;
  readonly createdAtMs: number | undefined;
}

interface DirectoryFacts {
  readonly ino: bigint;
  /** 0 where the file system keeps none, such as ext4 with 128-byte inodes. */
  readonly birthtimeNs: bigint;
}

/** What the file system says of a Worktree's administrative directory. */
interface AdminFacts extends DirectoryFacts {
  readonly name: string;
  readonly commondirMtimeNs: bigint;
}

interface WorktreeFacts {
  /** The working tree's own directory. */
  readonly tree: DirectoryFacts;
  /** Absent while the `.git` file names no administrative directory. */
  readonly admin?: AdminFacts | undefined;
}

/**
 * macOS and Windows never give a removed directory's inode to the next one, and an ordinary
 * `touch` can move a creation time there. Linux reuses inodes but fixes the creation time.
 */
const instanceOf = ({ ino, birthtimeNs }: DirectoryFacts, platform: NodeJS.Platform) => {
  if (ino !== 0n && (platform === "darwin" || platform === "win32")) return `${ino}`;

  return birthtimeNs === 0n ? undefined : `${ino}:${birthtimeNs}`;
};

const adminIdentity = (admin: AdminFacts, platform: NodeJS.Platform) =>
  `admin:${admin.name}:${instanceOf(admin, platform) ?? `${admin.ino}:m${admin.commondirMtimeNs}`}`;

/** Windows can give a directory made again under its old name the old creation time. */
const creationTimes = ({ tree, admin }: WorktreeFacts, platform: NodeJS.Platform) => {
  if (platform === "win32") return admin === undefined ? [] : [admin.commondirMtimeNs];

  return [tree.birthtimeNs, admin?.birthtimeNs || admin?.commondirMtimeNs || 0n].filter(
    (at) => at !== 0n
  );
};

export const worktreeIdentity = (
  facts: WorktreeFacts,
  platform: NodeJS.Platform
): WorktreeIdentity | undefined => {
  const { tree, admin } = facts;
  const instance = instanceOf(tree, platform);

  const parts = [
    ...(instance === undefined ? [] : [`tree:${instance}`]),
    ...(admin === undefined ? [] : [adminIdentity(admin, platform)]),
  ];

  const created = creationTimes(facts, platform);

  if (parts.length === 0) return undefined;

  return {
    identity: parts.join("/"),
    earlierIdentity:
      admin === undefined ? undefined : `gitdir:${admin.name}:${admin.commondirMtimeNs}`,
    createdAtMs:
      created.length === 0
        ? undefined
        : Number(created.reduce((a, b) => (a < b ? a : b)) / 1_000_000n),
  };
};

/** `tree:<instance>/admin:<name>:<instance>`, either part alone; neither in an earlier kind. */
const partsOf = (identity: string) => {
  const [, tree, admin] = /^(?:(tree:[^/]+))?\/?(?:(admin:.+))?$/.exec(identity) ?? [];

  return { tree, admin };
};

/** Whether `identity` names no working tree directory, as Sweeps from before ENG-1806 don't. */
export const lacksTree = (identity: string) => partsOf(identity).tree === undefined;

export const lacksAdmin = (identity: string) => partsOf(identity).admin === undefined;

/**
 * The same Worktree while either directory is: git's can be renamed or copied under a Worktree
 * that was never removed, and the working tree's can be replaced under the same git directory.
 */
export const sameWorktree = (a: string, b: string) => {
  const one = partsOf(a);
  const other = partsOf(b);

  return (
    a === b ||
    (one.tree !== undefined && one.tree === other.tree) ||
    (one.admin !== undefined && one.admin === other.admin)
  );
};

const observeAdmin = (path: string): AdminFacts | undefined => {
  try {
    const marker = join(path, ".git");

    if (!lstatSync(marker).isFile()) return undefined;
    const named = /^gitdir: (.+?)\r?\n?$/.exec(readFileSync(marker, "utf8"))?.[1];

    if (named === undefined) return undefined;
    const admin = resolve(path, named);
    const { mtimeNs } = statSync(join(admin, "commondir"), { bigint: true });
    const { ino, birthtimeNs } = statSync(admin, { bigint: true });

    return { name: basename(admin), ino, birthtimeNs, commondirMtimeNs: mtimeNs };
  } catch {
    return undefined;
  }
};

/**
 * A linked Worktree, by its working tree's directory and the administrative directory its `.git`
 * file names (ADR 0129). `worktree remove` and `add` make both again; nothing else changes both.
 */
export const observeWorktreeIdentity = (path: string): WorktreeIdentity | undefined => {
  try {
    const { ino, birthtimeNs } = statSync(path, { bigint: true });

    return worktreeIdentity(
      { tree: { ino, birthtimeNs }, admin: observeAdmin(path) },
      process.platform
    );
  } catch {
    return undefined;
  }
};
