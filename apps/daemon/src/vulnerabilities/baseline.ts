import type { Attempt, Constellation, LoopBasis, Task, TaskId } from "@polaris/protocol";
import { descendants } from "../constellation/loop/model.ts";
import { effectiveDeps } from "../constellation/parents.ts";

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

const externalDependencies = (
  task: Task,
  under: ReadonlyArray<Task>,
  internal: ReadonlySet<TaskId>
) =>
  new Set(
    [task, ...under.filter((child) => child.round === null)]
      .flatMap(({ deps }) => deps)
      .filter((id) => !internal.has(id))
  );

const externalReview = (graph: Constellation, dependencies: ReadonlySet<TaskId>) => {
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

const accepted = (attempt: Attempt) => attempt.state === "accepted";

/**
 * Outside Tasks whose accepted changes the review rests on: its dependencies, theirs (a parent's
 * included) and their children, and any Task whose accepted commit one of these started from (ADR 0129).
 */
const coveredTasks = (
  graph: Constellation,
  dependencies: ReadonlySet<TaskId>,
  internal: ReadonlySet<TaskId>
) => {
  const covered = new Set(dependencies);

  for (const id of covered) {
    const bases = new Set(
      graph.attempts
        .filter((attempt) => attempt.taskId === id && accepted(attempt))
        .map(({ base }) => base)
    );

    const under = [
      ...effectiveDeps(graph.tasks, id),
      ...graph.tasks.filter(({ parent }) => parent === id).map((child) => child.id),
      ...graph.attempts
        .filter(
          (attempt) =>
            accepted(attempt) && attempt.mergedHead != null && bases.has(attempt.mergedHead)
        )
        .map(({ taskId }) => taskId),
    ];

    for (const task of under) if (!internal.has(task)) covered.add(task);
  }

  return covered;
};

const changesOf = (attempts: ReadonlyArray<Attempt>, review: AcceptedChange | undefined) => {
  const changes = new Map<string, AcceptedChange>();
  let complete = true;

  for (const { base, mergedHead: head, claim } of attempts) {
    if (head == null || claim?.head !== head) complete = false;

    if (head != null && head !== base) changes.set(`${base}:${head}`, { base, head });
  }

  if (review !== undefined) changes.delete(`${review.base}:${review.head}`);

  return { complete, acceptedChanges: [...changes.values()] };
};

/** Use recorded Attempt bases and accepted Claims, not a Sweep's dispatch base. */
export const loopBaseline = (graph: Constellation, loop: TaskId) => {
  const task = graph.tasks.find((task) => task.id === loop);

  if (task?.loop == null) return undefined;
  const under = descendants(graph.tasks, loop);
  const internal = new Set([loop, ...under.map(({ id }) => id)]);
  const dependencies = externalDependencies(task, under, internal);
  const review = externalReview(graph, dependencies);

  const inherited = effectiveDeps(graph.tasks, loop).filter((id) => !internal.has(id));

  // Without one review there is no label to withhold, so nothing outside the Loop needs a pin.
  const covered =
    review === undefined
      ? new Set<TaskId>()
      : coveredTasks(graph, new Set([...dependencies, ...inherited]), internal);

  const attempts = graph.attempts.filter(
    (attempt) =>
      accepted(attempt) && (attempt.acceptedInLoop?.taskId === loop || covered.has(attempt.taskId))
  );

  return { review, ...changesOf(attempts, review) };
};

export const loopCountBasis = (
  baseline: ReturnType<typeof loopBaseline>
): Pick<LoopBasis, "head" | "acceptedChanges"> => {
  const head = baseline?.review?.head ?? null;
  const acceptedChanges = baseline?.acceptedChanges ?? [];

  return acceptedChanges.length === 0 ? { head } : { head, acceptedChanges };
};
