/**
 * What a retarget reads from git before it is decided: the lead branch and checkout it names,
 * checked against the Lead's repository, and the accepted work the new branch lacks (ADR 0099).
 */
import { dirname, isAbsolute } from "node:path";
import { type Constellation, ConstellationTransferError, type TaskId } from "@polaris/protocol";
import { resolveCommit } from "../../git/git.ts";
import { mergedInto } from "../../git/constellationBundles.ts";
import { listWorktrees, samePath } from "../../git/WorktreeTracker.ts";
import {
  foreignCheckout,
  integrationBranch,
  integrationWorktreePath,
  leadPathOf,
  leadWorktreePath,
} from "../leadCheckout.ts";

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

/** Who retargets: the user, or the Lead with the checkout its session started in (ADR 0099). */
export type RetargetCaller =
  | { readonly kind: "user" }
  | { readonly kind: "lead"; readonly checkout: string | undefined };

const refused = (code: string, message: string, fix: string) =>
  new ConstellationTransferError({ code, message, retryable: false, fix });

const listed = (paths: ReadonlyArray<string>) =>
  `${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}`;

/** A Task's or a Constellation's lead worktree: `<checkout>.worktrees/<Constellation>/<name>`. */
const polarisOwned = (path: string) => dirname(dirname(path)).endsWith(".worktrees");

/** The way past a branch another checkout holds: only the user, or its own Lead, may merge there. */
const busyFix = (holder: string, branch: string, by: RetargetCaller) =>
  by.kind === "user" || (by.checkout !== undefined && samePath(holder, by.checkout))
    ? `Retarget with checkout ${holder} to merge there, or switch it off ${branch} first.`
    : `Choose another branch, or ask the user: only the user may retarget to the checkout at ${holder}.`;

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

type WorktreeInfo = Awaited<ReturnType<typeof listWorktrees>>[number];

/** The checkout a retarget names, or why it can't be the target: unknown, Polaris's, or not the caller's. */
const namedCheckout = async (
  repo: string,
  worktrees: ReadonlyArray<WorktreeInfo>,
  named: string,
  by: RetargetCaller
): Promise<WorktreeInfo | ConstellationTransferError> => {
  const known = listed(worktrees.map((w) => w.path));

  if (!isAbsolute(named))
    return refused(
      "E-RETARGET-CHECKOUT",
      `${named} is not an absolute path`,
      `Pass the checkout's absolute path: ${known}.`
    );

  const checkout = worktrees.find((w) => samePath(w.path, named));

  // Listed by the Lead's repository and in its git directory: a path that resolves there is not enough.
  if (checkout === undefined || (await foreignCheckout(repo, checkout.path)) !== null)
    return refused(
      "E-RETARGET-CHECKOUT",
      `${named} is not a checkout of the Lead's repository`,
      `Choose one of its checkouts: ${known}; or add one with git worktree add.`
    );

  // A worker's worktree or a lead worktree is Polaris's to manage, never a merge target to name.
  if (polarisOwned(checkout.path))
    return refused(
      "E-RETARGET-CHECKOUT",
      `${checkout.path} is a worktree Polaris manages for a Task or a Constellation`,
      "Name a checkout the user or the Lead works in; to merge into a branch no checkout holds, pass branch alone."
    );

  // Only the user points Accepts at a working copy the Lead didn't start in.
  if (by.kind === "lead" && (by.checkout === undefined || !samePath(checkout.path, by.checkout)))
    return refused(
      "E-RETARGET-CHECKOUT",
      `${checkout.path} is not the checkout the Lead started in; only the user may point Accepts at it`,
      "Retarget the branch instead (Polaris merges in its own worktree), or ask the user to retarget the checkout."
    );

  return checkout;
};

/**
 * The lead target a retarget asks for, or why git can't hold it. `repo` is the Lead session's
 * own checkout, the anchor for its repository; a named checkout must be a worktree of that
 * repository, and the Lead may name only its own.
 */
export const leadTarget = async (
  graph: Constellation,
  repo: string,
  request: RetargetRequest,
  by: RetargetCaller
): Promise<LeadTarget | ConstellationTransferError> => {
  if (request.branch === null && request.checkout === null)
    return refused(
      "E-RETARGET",
      "A retarget names a branch, a checkout, or both",
      "Pass branch, checkout, or both."
    );

  const worktrees = await listWorktrees(repo);
  const named = request.checkout;
  const checkout = named === null ? undefined : await namedCheckout(repo, worktrees, named, by);

  if (checkout instanceof ConstellationTransferError) return checkout;

  // A branch alone keeps the recorded checkout: that one must still be the repository's too.
  const inherited = named === null ? graph.leadCheckout : undefined;
  const foreign = inherited === undefined ? null : await foreignCheckout(repo, inherited);

  if (foreign !== null) return foreign;

  const branch = request.branch ?? checkout?.branch ?? null;

  if (branch === null)
    return refused(
      "E-RETARGET-DETACHED",
      `The checkout at ${named} is not on a branch`,
      "Pass the branch to merge into as well, or check one out there first."
    );

  if ((await resolveCommit(repo, `refs/heads/${branch}`)) === null)
    return refused(
      "E-RETARGET-BRANCH",
      `The branch ${branch} does not exist in the Lead's repository`,
      `Create it first (git branch ${branch} <start>), then retarget again.`
    );

  const target = checkout?.path ?? leadPathOf(graph, repo) ?? repo;
  const holder = worktrees.find((w) => w.branch === branch);
  const integration = branch === integrationBranch(graph.id);

  const owned = integration
    ? integrationWorktreePath(worktrees[0]?.path ?? repo, graph.id)
    : leadWorktreePath(target, graph.id);

  // The default integration branch never follows another checkout, even the Lead's own.
  if (
    holder !== undefined &&
    !samePath(holder.path, owned) &&
    (integration || !samePath(holder.path, target))
  )
    return refused(
      "E-LEAD-BRANCH-BUSY",
      `The branch ${branch} is checked out at ${holder.path}`,
      polarisOwned(holder.path)
        ? `Polaris manages that worktree for other work: choose another branch.`
        : busyFix(holder.path, branch, by)
    );

  return {
    branch,
    checkout: checkout?.path ?? null,
    unmerged: await unmergedTasks(graph, repo, branch),
  };
};
