import type { Constellation, TaskId } from "@polaris/protocol";
import { descendants } from "../constellation/loop/model.ts";

/** Use the reviewed change's recorded base, never the checkout used to dispatch the Sweep. */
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

  const bases = new Set<string>();

  for (const id of dependencies) {
    const held = graph.attempts.findLast(
      (attempt) => attempt.taskId === id && attempt.state === "accepted"
    );

    if (held?.claim == null || !held.claim.commits.some((commit) => commit !== held.base))
      return undefined;
    bases.add(held.base);
  }

  return bases.size === 1 ? [...bases][0] : undefined;
};
