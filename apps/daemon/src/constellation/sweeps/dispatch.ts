/** Paired Sweeps at Dispatch (ENG-1088): naming the review Task dispatches its pairs' workers. */
import type { Task, TaskId } from "@polaris/protocol";
import type { ConstellationRecord } from "../../store/constellation.ts";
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
