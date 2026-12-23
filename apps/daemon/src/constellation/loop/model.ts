/**
 * Loops read from the folded graph (ADR 0122): which Loop holds a Task, which Tasks a Round
 * runs, and whether a Round is complete. Pure; nothing here decides or commits.
 */
import {
  type Attempt,
  type Constellation,
  ExitCondition,
  type Loop,
  type LoopBasis,
  LoopReading,
  SEVERITY_RANK,
  type Task,
  type TaskId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { ancestors, childTasks } from "../parents.ts";

/** A Loop still counting Rounds; an ended one reads as a plain Parent. */
const COUNTING: ReadonlySet<Loop["status"]> = new Set(["running", "exited", "capped", "unchecked"]);

export const loopOf = (graph: Constellation, taskId: TaskId) =>
  graph.loops.find((loop) => loop.taskId === taskId);

/** The Task of the Loop that holds `id`, by ancestry; a Loop does not hold itself. */
export const enclosingLoop = (tasks: ReadonlyArray<Task>, id: TaskId): Task | undefined => {
  const lineage = ancestors(tasks, id);

  return tasks.find((task) => task.loop !== null && lineage.has(task.id));
};

/** Capture both fields from the same Loop when an Attempt is dispatched (ADR 0129). */
export const dispatchLoop = (graph: Constellation, taskId: TaskId) => {
  const holder = enclosingLoop(graph.tasks, taskId);
  const loop = holder === undefined ? undefined : loopOf(graph, holder.id);

  return loop === undefined ? null : { taskId: loop.taskId, round: loop.round };
};

/** Whether dispatching this Task now starts it on a later Round of its Loop than `previous` ran in. */
export const startsRound = (graph: Constellation, taskId: TaskId, previous: Attempt | null) => {
  const loop = dispatchLoop(graph, taskId);

  return loop !== null && previous !== null && previous.round !== loop.round;
};

/** The Loop still counting Rounds by Vulnerabilities that holds `taskId`, if one does. */
export const countLoop = (graph: Constellation, taskId: TaskId): Loop | undefined => {
  const holder = enclosingLoop(graph.tasks, taskId);
  const loop = holder === undefined ? undefined : loopOf(graph, holder.id);

  return loop !== undefined && COUNTING.has(loop.status) && Predicate.isTagged(loop.until, "Count")
    ? loop
    : undefined;
};

export const acceptanceLoop = (attempt: Attempt | undefined) => attempt?.dispatchedInLoop ?? null;

/** Every Task under `id`, to any depth. */
export const descendants = (tasks: ReadonlyArray<Task>, id: TaskId): ReadonlyArray<Task> =>
  tasks.filter((task) => ancestors(tasks, task.id).has(id));

const latest = (graph: Constellation, taskId: TaskId) =>
  graph.attempts.findLast((attempt) => attempt.taskId === taskId);

/** Rounds have begun: a Round past the first, or an Attempt on any Task under the Loop. */
export const loopStarted = (graph: Constellation, tasks: ReadonlyArray<Task>, loopId: TaskId) => {
  if ((loopOf(graph, loopId)?.round ?? 1) > 1) return true;
  const under = new Set(descendants(tasks, loopId).map((task) => task.id));

  return graph.attempts.some((attempt) => under.has(attempt.taskId));
};

/**
 * An accepted Attempt from an earlier Round no longer counts: its Task runs again this Round.
 * A fix Task belongs to its one Round, so its acceptance stands.
 */
export const staleRound = (graph: Constellation, task: Task, attempt: Attempt) => {
  if (task.round !== null) return false;
  const holder = enclosingLoop(graph.tasks, task.id);
  const loop = holder === undefined ? undefined : loopOf(graph, holder.id);

  return loop !== undefined && COUNTING.has(loop.status) && attempt.round !== loop.round;
};

/** The Tasks that carry Attempts in the Loop's current Round: its leaves, less other Rounds' fix Tasks. */
export const roundTasks = (graph: Constellation, loop: Loop): ReadonlyArray<Task> =>
  descendants(graph.tasks, loop.taskId).filter(
    (task) =>
      !task.canceled &&
      !childTasks(graph.tasks, task.id).some((child) => !child.canceled) &&
      (task.round === null || task.round === loop.round)
  );

/** The accepted Attempts of the current Round, one per Task, when every Task has one. */
export const roundAttempts = (
  graph: Constellation,
  loop: Loop
): ReadonlyArray<Attempt> | undefined => {
  const tasks = roundTasks(graph, loop);
  const attempts: Array<Attempt> = [];

  for (const task of tasks) {
    const attempt = latest(graph, task.id);

    if (attempt?.state !== "accepted" || attempt.round !== loop.round) return undefined;
    attempts.push(attempt);
  }

  return attempts.length === 0 ? undefined : attempts;
};

export const currentRound = (loop: Loop) => loop.rounds.find((r) => r.round === loop.round);

/** The accepted Attempts a reading of the current Round is of, in a stable order. */
export const roundBasis = (graph: Constellation, loop: Loop): ReadonlyArray<Attempt["id"]> =>
  (roundAttempts(graph, loop) ?? []).map((attempt) => attempt.id).toSorted();

/** Whether a reading's basis is the Round as it stands: the same accepted Attempts. */
export const basisCurrent = (graph: Constellation, loop: Loop, basis: LoopBasis) => {
  const now = roundBasis(graph, loop);
  const read = basis.attempts.toSorted();

  return now.length === read.length && now.every((id, index) => id === read[index]);
};

/** A running Loop whose Round is complete and not yet checked: the Daemon's check is due. */
export const checkDue = (graph: Constellation, loop: Loop) =>
  loop.status === "running" &&
  currentRound(loop)?.reading == null &&
  !graph.tasks.some((task) => task.id === loop.taskId && task.canceled) &&
  roundAttempts(graph, loop) !== undefined;

/** The Daemon could not run the check: there is nothing to judge, so the Loop stops. */
export const notRun = (reading: LoopReading) =>
  LoopReading.match(reading, {
    Command: ({ exitCode }) => exitCode === null,
    Count: ({ count }) => count === null,
    Checks: () => false,
  });

/** Whether the exit condition holds on `reading`. Deterministic: no judgement is involved. */
export const metBy = (until: ExitCondition, reading: LoopReading) =>
  LoopReading.match(reading, {
    Command: ({ exitCode }) => Predicate.isTagged(until, "Command") && exitCode === 0,
    Count: ({ count }) =>
      Predicate.isTagged(until, "Count") && count !== null && count <= until.atMost,
    Checks: ({ checks, failed }) =>
      Predicate.isTagged(until, "Checks") && checks > 0 && failed.length === 0,
  });

/**
 * Whether `next` is stricter than `now`: every reading that meets it meets `now` too, and it is
 * not the same bar. Only counts compare; a command's or the checks' strictness can't be told.
 */
export const tighter = (now: ExitCondition, next: ExitCondition) => {
  if (!ExitCondition.guards.Count(now) || !ExitCondition.guards.Count(next)) return false;
  const wider = SEVERITY_RANK[next.of.severity] - SEVERITY_RANK[now.of.severity];

  return wider >= 0 && next.atMost <= now.atMost && (wider > 0 || next.atMost < now.atMost);
};

/** The checks on the Round's accepted Claims: receipts with a known outcome, and which failed. */
export const checksReading = (attempts: ReadonlyArray<Attempt>) => {
  const known = attempts.flatMap((attempt) =>
    attempt.receipts.filter(
      (receipt) => Predicate.isTagged(receipt, "Verified") || receipt.exitCode != null
    )
  );

  return LoopReading.cases.Checks.make({
    claims: attempts.length,
    checks: known.length,
    failed: attempts.flatMap((attempt) =>
      attempt.failedChecks.map((label) => `${attempt.taskId}: ${label}`)
    ),
  });
};
