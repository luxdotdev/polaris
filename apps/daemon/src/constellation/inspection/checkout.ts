import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Inspection, SessionId } from "@polaris/protocol";
import { Context } from "effect";
import { resolveCommit } from "../../git/git.ts";
import { gitStatus } from "../../git/status.ts";
import {
  createWorktree,
  listWorktrees,
  removeRegisteredWorktree,
  samePath,
} from "../../git/WorktreeTracker.ts";
import { foreignCheckout } from "../leadCheckout.ts";
import { gitOperation } from "../worktrees.ts";

const inspectorPaths = (root: string, sessionId: SessionId, head: string) => {
  const trees = `${root}.worktrees`;
  const group = join(trees, ".inspection");
  const key = createHash("sha256").update(sessionId).digest("hex").slice(0, 32);

  return [trees, group, join(group, `${key}-${head}`)] as const;
};

const open = (cwd: string, inspection: Inspection) =>
  gitOperation(async () => {
    if ((await resolveCommit(cwd, inspection.head)) !== inspection.head)
      throw new Error("The claimed commit is not in the Lead's repository");

    const worktrees = await listWorktrees(cwd);
    const paths = inspectorPaths(worktrees[0]?.path ?? cwd, inspection.sessionId, inspection.head);
    const path = paths[2];

    if (paths.some((piece) => lstatSync(piece, { throwIfNoEntry: false })?.isSymbolicLink()))
      throw new Error("The Inspection checkout path contains a symbolic link");

    const existing = worktrees.find((tree) => samePath(tree.path, path));

    if (existing === undefined) {
      if (lstatSync(path, { throwIfNoEntry: false }) !== undefined)
        throw new Error("The Inspection checkout path is occupied");

      await createWorktree({ repoPath: cwd, path, detach: inspection.head });
    } else if ((await foreignCheckout(cwd, path)) !== null) {
      throw new Error("The existing Inspection checkout is not part of this repository");
    }

    const status = await gitStatus(path);

    if (status.branch !== null || status.head !== inspection.head || status.entries.length > 0)
      throw new Error(
        "The Inspection checkout is no longer clean and detached at the claimed head"
      );

    return path;
  });

const release = (cwd: string, path: string, sessionId: SessionId) =>
  gitOperation(async () => {
    const worktrees = await listWorktrees(cwd);
    const tree = worktrees.find((item) => samePath(item.path, path));

    if (tree?.branch !== null) return;
    const expected = inspectorPaths(worktrees[0]?.path ?? cwd, sessionId, tree.head)[2];

    if (tree.path !== expected) return;

    await removeRegisteredWorktree({
      repoPath: cwd,
      path: tree.path,
      branch: null,
      head: tree.head,
      aliases: [path],
    });
  });

/** Detached checkouts pinned to an individual Inspection, not to a mutable worker branch. */
export class InspectionCheckouts extends Context.Reference<{
  readonly open: typeof open;
  readonly release: typeof release;
}>("polaris/constellation/InspectionCheckouts", { defaultValue: () => ({ open, release }) }) {}
