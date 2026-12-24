import { lstatSync } from "node:fs";
import type { Attempt, Constellation, PreparedWorktree } from "@polaris/protocol";
import { mergedInto } from "../../git/constellationBundles.ts";
import { resolveCommit } from "../../git/git.ts";
import { gitStatus } from "../../git/status.ts";
import { listWorktrees, samePath } from "../../git/WorktreeTracker.ts";
import type { WorktreeInfo } from "../../services.ts";
import { finalTask } from "../final.ts";
import { leadWorktreePath } from "../leadCheckout.ts";
import { accepted } from "../projections.ts";
import { type IgnoredFiles, ignoredFiles, uncommitted } from "./ignored.ts";

/** One candidate: the Attempt recorded in a worktree and the placement Polaris made for it. */
export interface CleanupCandidate {
  readonly attempt: Attempt;
  readonly prepared: PreparedWorktree;
}

export interface InspectInput extends CleanupCandidate {
  readonly graph: Constellation;
  readonly hostId: string;
  /** The Lead's checkout (or the worker Host's repository): never removed. */
  readonly leadPath: string;
  /** The ref holding the merged work: the lead branch, or a worker Host's fetched owner ref. */
  readonly mergedRef: string;
}

/** What the first look found removable; `recheck` compares against it right before removal. */
export interface Inspected {
  readonly kept: null;
  readonly entry: WorktreeInfo;
  readonly head: string;
  /** Listed with the removal, which deletes them (V-4). */
  readonly ignored: IgnoredFiles;
}

/** A look's outcome: kept with the reason, or removable as `Inspected`. */
export type Inspection =
  | {
      readonly kept: string;
      /** The directory is absent and git no longer lists it or its branch: the placement is over. */
      readonly gone?: boolean;
    }
  | Inspected;

const keep = (reason: string): Inspection => ({ kept: reason });

const ABSENT = "The worktree is already absent";

const LIVE_ATTEMPT: ReadonlySet<string> = new Set(["working", "blocked", "review"]);

const isSymlink = (path: string): boolean | null => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return null;
  }
};

const isLeadCheckout = (input: InspectInput, path: string) =>
  samePath(path, input.leadPath) ||
  (input.graph.leadCheckout !== undefined && samePath(path, input.graph.leadCheckout)) ||
  samePath(path, leadWorktreePath(input.leadPath, input.graph.id));

/** Whether the Task's work is final: its merging Gate or the final Task is accepted, or archived. */
const settled = (graph: Constellation, attempt: Attempt) => {
  const final = finalTask(graph.tasks);

  return (
    graph.state === "archived" ||
    (final !== undefined && accepted(graph, final.id)) ||
    graph.tasks.some(
      (t) =>
        t.kind === "gate" &&
        t.deps.includes(attempt.taskId) &&
        graph.attempts.findLast((a) => a.taskId === t.id)?.state === "accepted"
    )
  );
};

/** Checks on the records alone. Null when they pass. */
const recordBlock = (input: InspectInput): string | null => {
  const { attempt, prepared, graph } = input;

  if (!prepared.managed) return "The worktree was supplied by the user";

  if (attempt.hostId !== input.hostId) return "The worktree is on another Host";

  if (isLeadCheckout(input, prepared.worktree) || isLeadCheckout(input, attempt.worktree))
    return "The worktree is the lead checkout";

  if (
    graph.attempts.some((a) => samePath(a.worktree, prepared.worktree) && LIVE_ATTEMPT.has(a.state))
  )
    return "The worktree carries active work";

  if (!settled(graph, attempt)) return "The merging Gate has not been accepted";

  const links = [isSymlink(prepared.worktree), isSymlink(attempt.worktree)];

  if (links.includes(null)) return ABSENT;

  return links.includes(true) ? "The recorded path is a symlink" : null;
};

/** Registry, lock, branch, cleanliness and ancestry, as git sees them now. */
const gitBlock = async (
  input: InspectInput,
  entry: WorktreeInfo | undefined
): Promise<Inspection> => {
  if (entry === undefined) return keep("The worktree is not in git's worktree registry");

  if (entry.isMain) return keep("The worktree is the main worktree");

  if (isLeadCheckout(input, entry.path)) return keep("The worktree is the lead checkout");

  if (entry.lockReason !== undefined) return keep("The worktree is locked");

  if (entry.branch !== input.prepared.branch) return keep("The worktree registration changed");

  const status = await gitStatus(entry.path, { ignored: true });

  if (uncommitted(status).length > 0) return keep("The worktree has uncommitted changes");

  if ((await resolveCommit(input.leadPath, input.mergedRef)) === null)
    return keep("The merged Lead head is unavailable");

  if (status.head === null || !(await mergedInto(input.leadPath, status.head, input.mergedRef)))
    return keep("The worktree has unmerged commits");

  return { kept: null, entry, head: status.head, ignored: ignoredFiles(status) };
};

const registered = async (input: InspectInput) =>
  (await listWorktrees(input.prepared.repoPath)).find((w) =>
    samePath(w.path, input.prepared.worktree)
  );

/** Git may still list an absent worktree (an unmounted volume), or list its branch elsewhere. */
const isGone = async ({ prepared }: InspectInput) =>
  isSymlink(prepared.worktree) === null &&
  !(await listWorktrees(prepared.repoPath)).some(
    (w) => samePath(w.path, prepared.worktree) || w.branch === prepared.branch
  );

/** The first look: a reason to keep the worktree, or what was found removable. */
export const inspectCandidate = async (input: InspectInput): Promise<Inspection> => {
  const blocked = recordBlock(input);

  if (blocked === null) return gitBlock(input, await registered(input));

  return blocked === ABSENT ? { kept: ABSENT, gone: await isGone(input) } : keep(blocked);
};

/** Immediately before removal: the same entry, still clean, HEAD unmoved and merged. */
export const recheck = async (input: InspectInput, first: Inspected): Promise<Inspection> => {
  const again = await gitBlock(input, await registered(input));

  if (again.kept !== null) return again;

  if (!samePath(again.entry.path, first.entry.path))
    return keep("The worktree registration changed");

  return again.head === first.head ? again : keep("The worktree HEAD moved during cleanup");
};
