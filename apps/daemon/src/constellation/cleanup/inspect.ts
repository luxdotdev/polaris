import { statSync } from "node:fs";
import { dirname } from "node:path";
import type { Attempt, Constellation, PreparedWorktree } from "@polaris/protocol";
import { mergedInto } from "../../git/constellationBundles.ts";
import { resolveCommit } from "../../git/git.ts";
import { gitStatus } from "../../git/status.ts";
import {
  canonicalPath,
  listRegistry,
  type RegisteredWorktree,
  samePath,
} from "../../git/WorktreeTracker.ts";
import type { WorktreeInfo } from "../../services.ts";
import { finalTask } from "../final.ts";
import { leadWorktreePath } from "../leadCheckout.ts";
import { accepted } from "../projections.ts";
import type { DeviceOf } from "./devices.ts";
import { type IgnoredFiles, ignoredFiles, uncommitted } from "./ignored.ts";
import { presenceAt } from "./presence.ts";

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
  /** Canonical spellings of the paths git lists, looked up once per run (V-7). */
  readonly registryPath: (path: string) => string;
  readonly deviceOf: DeviceOf;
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
      /** The worktree was removed or deleted by hand, and its branch is nowhere else: it is over. */
      readonly gone?: boolean;
    }
  | Inspected;

const keep = (reason: string): Inspection => ({ kept: reason });

const ABSENT = "The worktree is already absent";

const LIVE_ATTEMPT: ReadonlySet<string> = new Set(["working", "blocked", "review"]);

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
    graph.attempts.some((a) => LIVE_ATTEMPT.has(a.state) && samePath(a.worktree, prepared.worktree))
  )
    return "The worktree carries active work";

  if (!settled(graph, attempt)) return "The merging Gate has not been accepted";

  const found = [presenceAt(prepared.worktree), presenceAt(attempt.worktree)];

  if (found.includes("unknown")) return "The worktree can't be read right now";

  if (found.includes("absent")) return ABSENT;

  return found.includes("symlink") ? "The recorded path is a symlink" : null;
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

/** The entry at the placement's path. Git prints real paths, so the first pass nearly always finds it. */
const entryOf = (entries: ReadonlyArray<RegisteredWorktree>, input: InspectInput) => {
  const path = canonicalPath(input.prepared.worktree);

  return (
    entries.find((e) => e.info.path === path) ??
    entries.find((e) => input.registryPath(e.info.path) === path)
  );
};

const registered = async (input: InspectInput) =>
  entryOf(await listRegistry(input.prepared.repoPath), input)?.info;

/**
 * Whether a listed worktree was deleted from the directory it was in, rather than its volume
 * unmounted. The directory must be on the device git last saw the worktree's files on, which a bare
 * mount point is not, and changed since the Attempt started. Anything unknown is no.
 */
const deletedInPlace = async ({ attempt, prepared, deviceOf }: InspectInput, listed: string) => {
  const device = await deviceOf(prepared.repoPath, listed);

  try {
    const parent = statSync(dirname(prepared.worktree));

    // Git keeps the low 32 bits.
    return parent.dev >>> 0 === device && parent.mtimeMs > Date.parse(attempt.startedAt);
  } catch {
    return false;
  }
};

/**
 * An absent worktree is over once git dropped it, or calls it prunable after a deletion by hand.
 * Git says prunable for one it can't read too, so only a look that finds nothing counts.
 */
export const isGone = async (input: InspectInput, entries: ReadonlyArray<RegisteredWorktree>) => {
  const { prepared } = input;
  const own = entryOf(entries, input);

  if (entries.some((e) => e !== own && e.info.branch === prepared.branch)) return false;

  if (presenceAt(prepared.worktree) !== "absent") return false;

  return (
    own === undefined ||
    (own.prunable &&
      own.info.lockReason === undefined &&
      own.info.branch === prepared.branch &&
      (await deletedInPlace(input, own.info.path)))
  );
};

/** The first look: a reason to keep the worktree, or what was found removable. */
export const inspectCandidate = async (input: InspectInput): Promise<Inspection> => {
  const blocked = recordBlock(input);

  if (blocked === null) return gitBlock(input, await registered(input));

  if (blocked !== ABSENT) return keep(blocked);

  return { kept: ABSENT, gone: await isGone(input, await listRegistry(input.prepared.repoPath)) };
};

/** Immediately before removal: the same entry, still clean, HEAD unmoved and merged. */
export const recheck = async (input: InspectInput, first: Inspected): Promise<Inspection> => {
  const again = await gitBlock(input, await registered(input));

  if (again.kept !== null) return again;

  if (!samePath(again.entry.path, first.entry.path))
    return keep("The worktree registration changed");

  return again.head === first.head ? again : keep("The worktree HEAD moved during cleanup");
};
