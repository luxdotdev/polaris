import { lstatSync } from "node:fs";
import { join } from "node:path";

interface WorktreeIdentity {
  readonly identity: string;
  readonly createdAtMs: number | undefined;
}

/** A linked Worktree's `.git` file is recreated on removal, not on changes to branch or HEAD. */
export const observeWorktreeIdentity = (path: string): WorktreeIdentity | undefined => {
  try {
    const marker = lstatSync(join(path, ".git"), { bigint: true, throwIfNoEntry: false });

    if (!marker?.isFile()) return undefined;
    const created = marker.birthtimeNs > 0n ? marker.birthtimeNs : undefined;

    return {
      identity: `${marker.dev}:${marker.ino}:${created ?? marker.ctimeNs}`,
      createdAtMs: created === undefined ? undefined : Number(created / 1_000_000n),
    };
  } catch {
    return undefined;
  }
};
