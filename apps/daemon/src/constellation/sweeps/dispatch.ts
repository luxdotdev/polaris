/** Paired Sweeps at Dispatch (ENG-1088): naming the review Task dispatches its pairs' workers. */
import type {
  Attempt,
  ConstellationFinding,
  Task,
  TaskId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { finding } from "../decision.ts";
import { childTasks, effectiveDeps } from "../parents.ts";
import { accepted, latestAttempt, projectTask } from "../projections.ts";
import { pairedOf, pairOf } from "./declare.ts";

/** Ready, or named after its last Attempt was lost or failed with its dependencies accepted. */
export const dispatchable = (record: ConstellationRecord, task: Task, named: boolean): boolean =>
  projectTask(record, task).state === "ready" ||
  (named &&
    !task.canceled &&
    effectiveDeps(record.graph.tasks, task.id).every((dep) => accepted(record.graph, dep)) &&
    ["lost", "failed"].includes(latestAttempt(record.graph, task.id)?.state ?? ""));

/** A review Task's worker Tasks that are not canceled. */
export const pairWorkers = (tasks: ReadonlyArray<Task>, review: TaskId): ReadonlyArray<Task> =>
  childTasks(tasks, review).filter((child) => !child.canceled && pairOf(child) !== null);

/**
 * The Tasks a Dispatch names, with each paired Sweeps review Task replaced by its dispatchable
 * workers, each under the review Task's placement. One with none stays, for the decider to refuse.
 */
export const expandPaired = <Request extends { readonly taskId: TaskId }>(
  record: ConstellationRecord,
  requests: ReadonlyArray<Request>
): ReadonlyArray<Request> =>
  requests.flatMap((request) => {
    const task = record.graph.tasks.find((t) => t.id === request.taskId);

    if (pairedOf(task) === null) return [request];

    const workers = pairWorkers(record.graph.tasks, request.taskId).filter((worker) =>
      dispatchable(record, worker, true)
    );

    return workers.length === 0
      ? [request]
      : workers.map((worker) => ({ ...request, taskId: worker.id }));
  });

interface Placed {
  readonly taskId: TaskId;
  readonly worker?: WorkerPlacement | null | undefined;
}

/** What a placement fixes that every pair would then share; null when each gets its own. */
const fixedByPlacement = (worker: WorkerPlacement | null | undefined): string | null => {
  if (worker == null) return null;

  if (Predicate.isTagged(worker, "Existing")) return `session ${worker.sessionId}`;

  if (worker.worktree != null) return `worktree ${worker.worktree}`;

  return worker.branch == null ? null : `branch ${worker.branch}`;
};

const samePath = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

const reviewOf = (record: ConstellationRecord, taskId: TaskId) =>
  pairOf(record.graph.tasks.find((t) => t.id === taskId))?.of ?? null;

const sharesWith = (id: TaskId, sibling: TaskId, review: TaskId, what: string) =>
  finding(
    "E-SWEEP-WORKTREE",
    `${id} would sweep ${what} of ${sibling}, another pair of ${review}: each pair works in its own`,
    `Dispatch ${id} without worktree and branch, or name ones no other pair of ${review} uses.`
  );

/**
 * Why a Dispatch as named would put two pairs of one review Task in one worktree, branch or
 * session; checked before anything is prepared, on the Tasks as the caller named them.
 */
export const sharedPlacements = (
  record: ConstellationRecord,
  requests: ReadonlyArray<Placed>
): ReadonlyArray<ConstellationFinding> =>
  requests.flatMap((request, index) => {
    const task = record.graph.tasks.find((t) => t.id === request.taskId);
    const fixed = fixedByPlacement(request.worker);

    if (fixed === null) return [];

    if (pairedOf(task) !== null)
      return [
        finding(
          "E-SWEEP-WORKTREE",
          `${request.taskId}'s pairs each sweep in their own worktree, on their own branch and session; ${fixed} would be shared by all of them`,
          `Dispatch ${request.taskId} without worktree, branch and sessionId, or dispatch its workers by id, each with its own.`
        ),
      ];

    const review = reviewOf(record, request.taskId);

    const twin = requests.find(
      (other, at) =>
        at < index &&
        review !== null &&
        reviewOf(record, other.taskId) === review &&
        fixedByPlacement(other.worker) === fixed
    );

    return review === null || twin === undefined
      ? []
      : [sharesWith(request.taskId, twin.taskId, review, `in the ${fixed}`)];
  });

/** The sibling pair whose worktree or branch a pair's prepared Attempt would sweep in, if any. */
export const sharedWorktree = (
  record: ConstellationRecord,
  draft: Attempt,
  prepared: ReadonlyArray<Attempt>
): ConstellationFinding | null => {
  const review = reviewOf(record, draft.taskId);

  if (review === null) return null;

  const sibling = [...record.graph.attempts, ...prepared].find(
    (other) =>
      other.taskId !== draft.taskId &&
      reviewOf(record, other.taskId) === review &&
      (samePath(other.worktree, draft.worktree) || other.branch === draft.branch)
  );

  return sibling === undefined
    ? null
    : sharesWith(
        draft.taskId,
        sibling.taskId,
        review,
        samePath(sibling.worktree, draft.worktree)
          ? `in the worktree ${draft.worktree}`
          : `on the branch ${draft.branch}`
      );
};
