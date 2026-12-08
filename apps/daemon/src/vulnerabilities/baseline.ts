import type { Attempt, Constellation, TaskId } from "@polaris/protocol";
import { descendants } from "../constellation/loop/model.ts";

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

const reviewed = (attempt: Attempt | undefined) => {
  if (attempt?.state !== "accepted" || attempt.claim == null) return undefined;

  const { base, claim, mergedHead } = attempt;
  const { head } = claim;

  if (mergedHead !== head || head === base || !FULL_SHA.test(head) || !FULL_SHA.test(base))
    return undefined;

  return claim.commits.some((commit) => commit !== base) ? { base, head } : undefined;
};

/** Use the reviewed change's recorded base and accepted Claim, not a Sweep's live checkout. */
export const loopBaseline = (graph: Constellation, loop: TaskId) => {
  const task = graph.tasks.find((task) => task.id === loop);

  if (task?.loop == null) return undefined;
  const under = descendants(graph.tasks, loop);
  const internal = new Set([loop, ...under.map(({ id }) => id)]);

  const dependencies = new Set(
    [task, ...under.filter((child) => child.round === null)]
      .flatMap(({ deps }) => deps)
      .filter((id) => !internal.has(id))
  );

  let pinned: ReturnType<typeof reviewed>;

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
