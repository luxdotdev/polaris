/**
 * What a retarget reads from git before it is decided: the lead branch and checkout it names,
 * checked against the Lead's repository, and the accepted work the new branch lacks (ADR 0099).
 */
import { dirname, isAbsolute } from "node:path";
import { type Constellation, ConstellationTransferError, type TaskId } from "@polaris/protocol";
import { resolveCommit } from "../../git/git.ts";
import { mergedInto } from "../../git/constellationBundles.ts";
import { listWorktrees, samePath } from "../../git/WorktreeTracker.ts";
import { leadWorktreePath } from "../leadCheckout.ts";

export interface LeadTarget {
  readonly branch: string;
  /** Null when the retarget names no checkout: the recorded one stands. */
  readonly checkout: string | null;
  readonly unmerged: ReadonlyArray<TaskId>;
}

export interface RetargetRequest {
  readonly branch: string | null;
  readonly checkout: string | null;
}

const refused = (code: string, message: string, fix: string) =>
  new ConstellationTransferError({ code, message, retryable: false, fix });

const listed = (paths: ReadonlyArray<string>) =>
  `${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}`;

/** A Task's or a Constellation's lead worktree: `<checkout>.worktrees/<Constellation>/<name>`. */
const polarisOwned = (path: string) => dirname(dirname(path)).endsWith(".worktrees");

/** Accepted Tasks whose claimed heads `branch` does not contain: work a retarget leaves behind. */
const unmergedTasks = async (graph: Constellation, repo: string, branch: string) => {
  const tasks: Array<TaskId> = [];

  for (const attempt of graph.attempts) {
    if (attempt.state !== "accepted" || attempt.claim === null) continue;

    if (!(await mergedInto(repo, attempt.claim.head, `refs/heads/${branch}`)))
      tasks.push(attempt.taskId);
  }

  return [...new Set(tasks)];
};

/**
 * The lead target a retarget asks for, or why git can't hold it. `leadPath` is the Lead's
 * checkout now; a named checkout must be a worktree of the same repository.
 */
export const leadTarget = async (
  graph: Constellation,
  leadPath: string,
  request: RetargetRequest
): Promise<LeadTarget | ConstellationTransferError> => {
  if (request.branch === null && request.checkout === null)
    return refused(
      "E-RETARGET",
      "A retarget names a branch, a checkout, or both",
      "Pass branch, checkout, or both."
    );

  const worktrees = await listWorktrees(leadPath);
  const named = request.checkout;

  if (named !== null && !isAbsolute(named))
    return refused(
      "E-RETARGET-CHECKOUT",
      `${named} is not an absolute path`,
      `Pass the checkout's absolute path: ${listed(worktrees.map((w) => w.path))}.`
    );

  const checkout = named === null ? undefined : worktrees.find((w) => samePath(w.path, named));

  if (named !== null && checkout === undefined)
    return refused(
      "E-RETARGET-CHECKOUT",
      `${named} is not a checkout of the Lead's repository`,
      `Choose one of its checkouts: ${listed(worktrees.map((w) => w.path))}; or add one with git worktree add.`
    );

  // A worker's worktree or a lead worktree is Polaris's to manage, never a merge target to name.
  if (checkout !== undefined && polarisOwned(checkout.path))
    return refused(
      "E-RETARGET-CHECKOUT",
      `${checkout.path} is a worktree Polaris manages for a Task or a Constellation`,
      "Name a checkout the user or the Lead works in; to merge into a branch no checkout holds, pass branch alone."
    );

  const branch = request.branch ?? checkout?.branch ?? null;

  if (branch === null)
    return refused(
      "E-RETARGET-DETACHED",
      `The checkout at ${named} is not on a branch`,
      "Pass the branch to merge into as well, or check one out there first."
    );

  if ((await resolveCommit(leadPath, `refs/heads/${branch}`)) === null)
    return refused(
      "E-RETARGET-BRANCH",
      `The branch ${branch} does not exist in the Lead's repository`,
      `Create it first (git branch ${branch} <start>), then retarget again.`
    );

  const target = checkout?.path ?? leadPath;
  const holder = worktrees.find((w) => w.branch === branch);

  // Accept merges where the branch is checked out only when that is the lead's own or Polaris's.
  if (
    holder !== undefined &&
    !samePath(holder.path, target) &&
    !samePath(holder.path, leadWorktreePath(target, graph.id))
  )
    return refused(
      "E-LEAD-BRANCH-BUSY",
      `The branch ${branch} is checked out at ${holder.path}`,
      polarisOwned(holder.path)
        ? `Polaris manages that worktree for other work: choose another branch.`
        : `If that checkout is yours or the user has said to merge there, retarget with checkout ${holder.path}; otherwise ask the user, or switch it off ${branch} first.`
    );

  return {
    branch,
    checkout: checkout?.path ?? null,
    unmerged: await unmergedTasks(graph, leadPath, branch),
  };
};
