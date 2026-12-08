import type { Attempt, Constellation, LoopBasis, Task, TaskId } from "@polaris/protocol";
import { descendants } from "../constellation/loop/model.ts";

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

export type AcceptedChange = NonNullable<LoopBasis["acceptedChanges"]>[number];

const reviewed = (attempt: Attempt | undefined) => {
  if (attempt?.state !== "accepted" || attempt.claim == null) return undefined;

  const { base, claim, mergedHead } = attempt;
  const { head } = claim;

  if (mergedHead !== head || head === base || !FULL_SHA.test(head) || !FULL_SHA.test(base))
    return undefined;

  return claim.commits.some((commit) => commit !== base) ? { base, head } : undefined;
};

const externalReview = (
  graph: Constellation,
  task: Task,
  under: ReadonlyArray<Task>,
  internal: ReadonlySet<TaskId>
) => {
  const dependencies = new Set(
    [task, ...under.filter((child) => child.round === null)]
      .flatMap(({ deps }) => deps)
      .filter((id) => !internal.has(id))
  );

  let pinned: AcceptedChange | undefined;

  for (const id of dependencies) {
    const review = reviewed(graph.attempts.findLast((attempt) => attempt.taskId === id));

    if (
      review === undefined ||
      (pinned !== undefined && (pinned.base !== review.base || pinned.head !== review.head))
    )
      return undefined;
    pinned = review;
  }

  return pinned;
};

const acceptedInside = (graph: Constellation, internal: ReadonlySet<TaskId>) => {
  const changes = new Map<string, AcceptedChange>();
  let complete = true;

  for (const attempt of graph.attempts) {
    if (attempt.state !== "accepted" || !internal.has(attempt.taskId)) continue;
    const { base, mergedHead: head, claim } = attempt;

    if (head == null || claim?.head !== head) complete = false;

    if (head != null && head !== base) changes.set(`${base}:${head}`, { base, head });
  }

  return { complete, acceptedChanges: [...changes.values()] };
};

/** Use recorded Attempt bases and accepted Claims, not a Sweep's dispatch base. */
export const loopBaseline = (graph: Constellation, loop: TaskId) => {
  const task = graph.tasks.find((task) => task.id === loop);

  if (task?.loop == null) return undefined;
  const under = descendants(graph.tasks, loop);
  const internal = new Set([loop, ...under.map(({ id }) => id)]);

  return {
    review: externalReview(graph, task, under, internal),
    ...acceptedInside(graph, internal),
  };
};

export const loopCountBasis = (
  baseline: ReturnType<typeof loopBaseline>
): Pick<LoopBasis, "head" | "acceptedChanges"> => {
  const head = baseline?.review?.head ?? null;
  const acceptedChanges = baseline?.acceptedChanges ?? [];

  return acceptedChanges.length === 0 ? { head } : { head, acceptedChanges };
};
