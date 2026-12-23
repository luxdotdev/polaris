/**
 * The checkout that holds a Constellation's lead branch: where Accept merges and a Gate runs.
 * Never the Workspace root's current branch unless that is the lead branch (docs/adr/0099).
 */
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { type Constellation, ConstellationTransferError } from "@polaris/protocol";
import { findRepoRoot, gitText, HOOKS_OFF, resolveCommit } from "../git/git.ts";
import { gitStatus } from "../git/status.ts";
import { checkWorktreePath, listWorktrees, samePath } from "../git/WorktreeTracker.ts";

const constellationPath = (root: string, id: string) => {
  if (!/^[a-zA-Z0-9_-]+$/.test(id))
    throw new Error("Constellation IDs must be single path components");

  return join(`${root}.worktrees`, id);
};

/** Legacy and retargeted lead worktrees keep their original path. */
export const leadWorktreePath = (leadPath: string, constellationId: string) =>
  join(constellationPath(leadPath, constellationId), "@lead");

export const integrationWorktreePath = (root: string, id: string) =>
  join(constellationPath(root, id), "integration");

/** Distinct from a Task's default branch and from the Lead session's source branch. */
export const integrationBranch = (id: string) => `polaris/integration/${id}/lead`;

export const isIntegrationBranch = (branch: string) =>
  /^polaris\/integration\/[a-zA-Z0-9_-]+\/lead$/.test(branch);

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

const integrationPath = (root: string, id: string) => {
  const path = integrationWorktreePath(root, id);

  for (const piece of [`${root}.worktrees`, constellationPath(root, id), path]) {
    if (lstatSync(piece, { throwIfNoEntry: false })?.isSymbolicLink())
      return refused(
        "E-LEAD-WORKTREE",
        `${piece} is a symbolic link`,
        "Move the link aside; Polaris needs its own integration worktree directory."
      );
  }

  return path;
};

/** Provision the new Plan's integration branch at the starting commit without checking it out in the Lead's session. */
export const startIntegration = async (cwd: string, id: string) => {
  if ((await findRepoRoot(cwd)) === null) return undefined;
  const head = await resolveCommit(cwd, "HEAD");

  if (head === null) return undefined;
  const worktrees = await listWorktrees(cwd);
  const root = worktrees[0]?.path ?? cwd;
  const path = integrationPath(root, id);

  if (path instanceof ConstellationTransferError) return path;
  const branch = integrationBranch(id);
  const registered = worktrees.find((w) => samePath(w.path, path));

  if (registered?.branch === branch && registered.head === head)
    return (await foreignCheckout(cwd, path)) ?? branch;

  if (
    registered !== undefined ||
    existsSync(path) ||
    (await resolveCommit(cwd, `refs/heads/${branch}`)) !== null
  )
    return refused(
      "E-LEAD-WORKTREE",
      `The integration worktree or branch for ${id} already exists`,
      `Keep the existing work and start a new Constellation with a different id.`
    );

  await checkWorktreePath(cwd, path);
  await gitText(cwd, [...HOOKS_OFF, "worktree", "add", "--quiet", "-b", branch, path, head]);

  return branch;
};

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
  const integrate = branch === integrationBranch(graph.id);

  const path = integrate
    ? integrationPath(worktrees[0]?.path ?? leadPath, graph.id)
    : leadWorktreePath(leadPath, graph.id);

  if (path instanceof ConstellationTransferError) return path;

  if (!integrate && holder !== undefined && samePath(holder.path, leadPath)) return leadPath;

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

  await checkWorktreePath(leadPath, path);
  await gitText(leadPath, [...HOOKS_OFF, "worktree", "add", "--quiet", path, branch]);

  return path;
};
