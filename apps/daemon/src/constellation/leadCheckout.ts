/**
 * The checkout that holds a Constellation's lead branch: where Accept merges and a Gate runs.
 * Never the Workspace root's current branch unless that is the lead branch (docs/adr/0099).
 */
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { type Constellation, ConstellationTransferError } from "@polaris/protocol";
import { gitText, HOOKS_OFF, resolveCommit } from "../git/git.ts";
import { gitStatus } from "../git/status.ts";
import { listWorktrees, samePath } from "../git/WorktreeTracker.ts";

/** `@` keeps it apart from Task worktrees, whose IDs are plain path components. */
export const leadWorktreePath = (leadPath: string, constellationId: string) => {
  if (!/^[a-zA-Z0-9_-]+$/.test(constellationId))
    throw new Error("Constellation IDs must be single path components");

  return join(`${leadPath}.worktrees`, constellationId, "@lead");
};

/** The ref new work branches from and merges are checked against: the lead branch, else HEAD. */
export const leadRef = (graph: Constellation) =>
  graph.leadBranch === undefined ? "HEAD" : `refs/heads/${graph.leadBranch}`;

/**
 * The Lead's checkout as recorded: a retarget's, else the Lead session's own directory.
 * Unchecked: git work goes through `verifiedLeadPath`.
 */
export const leadPathOf = (graph: Constellation, sessionCwd: string | undefined) =>
  graph.leadCheckout ?? sessionCwd;

/** A checkout's repository: its git common directory, resolved through every symlink. */
const repositoryOf = async (path: string) => {
  try {
    return realpathSync.native(
      await gitText(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    );
  } catch {
    return null;
  }
};

/**
 * Why `path` is not a checkout of the repository `repo` is in, or null when it is one: the
 * same git common directory, and listed by that repository as a worktree. A path that only
 * resolves to the same place, such as a symlink to another clone, is refused.
 */
export const foreignCheckout = async (repo: string, path: string) => {
  const [mine, theirs] = await Promise.all([repositoryOf(repo), repositoryOf(path)]);

  const member =
    mine !== null &&
    mine === theirs &&
    (await listWorktrees(repo)).some((w) => samePath(w.path, path));

  return member
    ? null
    : new ConstellationTransferError({
        code: "E-LEAD-CHECKOUT",
        message: `The lead checkout at ${path} is not a checkout of the Lead's repository at ${repo}`,
        retryable: false,
        fix: `Restore it as a worktree of that repository (or remove it and run git worktree prune), or retarget with checkout ${repo}; nothing was merged or changed.`,
      });
};

/**
 * The Lead's checkout for git work, checked each time: a recorded checkout must still belong
 * to the repository the Lead's session is in (ADR 0099). Undefined when the session's is unknown.
 */
export const verifiedLeadPath = async (
  graph: Constellation,
  sessionCwd: string | undefined
): Promise<string | undefined | ConstellationTransferError> => {
  const recorded = graph.leadCheckout;

  if (recorded === undefined || sessionCwd === undefined) return sessionCwd;

  return (await foreignCheckout(sessionCwd, recorded)) ?? recorded;
};

/** For reads and cleanup: the verified checkout, else the Lead session's own repository. */
export const ownLeadPath = async (graph: Constellation, sessionCwd: string | undefined) => {
  const path = await verifiedLeadPath(graph, sessionCwd).catch(() => sessionCwd);

  return path instanceof ConstellationTransferError ? sessionCwd : path;
};

/** The branch the Lead's checkout is on, recorded when a graph starts; null when detached. */
export const currentBranch = async (leadPath: string) => (await gitStatus(leadPath)).branch;

const refused = (code: string, message: string, fix: string) =>
  new ConstellationTransferError({ code, message, retryable: false, fix });

/**
 * The Lead's checkout when it is on the lead branch, else the Daemon-owned lead worktree,
 * created or switched to it; refuses when another checkout holds the branch, or when the lead
 * worktree is no longer in the Lead's repository. A graph without a recorded lead branch keeps
 * the Lead's own checkout. `leadPath` is already verified (`verifiedLeadPath`).
 */
export const leadCheckout = async (
  graph: Constellation,
  leadPath: string
): Promise<string | ConstellationTransferError> => {
  const branch = graph.leadBranch;

  if (branch === undefined) return leadPath;

  const worktrees = await listWorktrees(leadPath);
  const holder = worktrees.find((w) => w.branch === branch);
  const path = leadWorktreePath(leadPath, graph.id);

  // Our own spelling, not git's, so each call returns the same string.
  if (holder !== undefined && samePath(holder.path, leadPath)) return leadPath;

  // The lead worktree's registration alone is not trusted: its directory may have been swapped.
  if (holder !== undefined && samePath(holder.path, path))
    return (await foreignCheckout(leadPath, path)) ?? path;

  // Another session's checkout: merging there would move work under it.
  if (holder !== undefined)
    return refused(
      "E-LEAD-BRANCH-BUSY",
      `The lead branch ${branch} is checked out at ${holder.path}`,
      `Switch that checkout off ${branch}, then accept again; Polaris merges in its own worktree.`
    );

  if ((await resolveCommit(leadPath, `refs/heads/${branch}`)) === null)
    return refused(
      "E-LEAD-BRANCH",
      `The lead branch ${branch} no longer exists`,
      `Recreate ${branch} at the integrated work, then accept again.`
    );

  const registered = worktrees.find((w) => samePath(w.path, path));

  if (registered !== undefined) {
    const foreign = await foreignCheckout(leadPath, path);

    if (foreign !== null) return foreign;

    // Moved off the lead branch: switch back; git refuses when that would lose changes.
    await gitText(path, [...HOOKS_OFF, "checkout", "--quiet", branch]);

    return path;
  }

  if (existsSync(path))
    return refused(
      "E-LEAD-WORKTREE",
      `${path} holds a directory git doesn't know as a worktree`,
      `Move it aside, then accept again; Polaris checks out ${branch} there.`
    );

  await gitText(leadPath, [...HOOKS_OFF, "worktree", "add", "--quiet", path, branch]);

  return path;
};
