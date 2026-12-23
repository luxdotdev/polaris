/** What a plan may do to Loops (ADR 0122): where one may be declared and what its Rounds fix. */
import { Task, type Constellation, type TaskId } from "@polaris/protocol";
import { declaredTaskData } from "../data.ts";
import type { GraphDecision } from "../decision.ts";
import { childTasks } from "../parents.ts";
import { activeAttempt, latestAttempt } from "../projections.ts";
import { descendants, enclosingLoop, loopOf, loopStarted } from "./model.ts";

/** The Round a newly mapped Task belongs to: a started Loop's current one makes it a fix Task. */
export const fixRound = (graph: Constellation, tasks: ReadonlyArray<Task>, id: TaskId) => {
  const holder = enclosingLoop(tasks, id);

  if (holder === undefined || !loopStarted(graph, tasks, holder.id)) return null;

  return loopOf(graph, holder.id)?.round ?? null;
};

/** Stamp each Task this plan adds under a started Loop with that Loop's current Round. */
export const stampRounds = (
  graph: Constellation,
  candidate: Map<TaskId, Task>,
  added: ReadonlySet<TaskId>
) => {
  const tasks = [...candidate.values()];

  for (const id of added) {
    const task = candidate.get(id);
    const round = fixRound(graph, tasks, id);

    if (task !== undefined && round !== null)
      candidate.set(
        id,
        new Task({ ...declaredTaskData(task), round, revision: task.revision, canceled: false })
      );
  }
};

const same = (a: Task["loop"], b: Task["loop"]) => JSON.stringify(a) === JSON.stringify(b);

const isLoop = (tasks: ReadonlyArray<Task>, id: TaskId) =>
  tasks.some((t) => t.id === id && t.loop !== null && !t.canceled);

const validateDeclared = (d: GraphDecision, tasks: ReadonlyArray<Task>, task: Task) => {
  if (!childTasks(tasks, task.id).some((child) => !child.canceled))
    d.reject(
      "E-LOOP-EMPTY",
      `Loop ${task.id} has no Tasks to run`,
      `Add ${task.id}'s children in the same plan, each with parent ${task.id}.`
    );

  if (
    enclosingLoop(tasks, task.id) !== undefined ||
    descendants(tasks, task.id).some((under) => under.loop !== null && !under.canceled)
  )
    d.reject(
      "E-LOOP-NESTED",
      `Loop ${task.id} is nested with another Loop`,
      "Keep one Loop per subtree: map the inner work as plain Tasks."
    );
};

/** A Loop whose Rounds have started keeps its definition. */
const validateDefinition = (d: GraphDecision, tasks: ReadonlyArray<Task>, task: Task) => {
  const before = d.record.graph;
  const old = before.tasks.find((t) => t.id === task.id);

  if (old === undefined || same(old.loop, task.loop)) return;

  if (loopStarted(before, before.tasks, task.id) || loopStarted(before, tasks, task.id))
    d.reject(
      "E-LOOP-STARTED",
      `${task.id}'s Tasks have already started`,
      old.loop === null
        ? `Declare a Loop before its children start: map a new parent with loop.`
        : `Its Rounds have begun: raise its cap, tighten its count or end it with loop, not an edit.`
    );
};

/** Active Attempts keep their Loop membership; started Loops also keep their settled members. */
const validateMove = (d: GraphDecision, tasks: ReadonlyArray<Task>, task: Task) => {
  const before = d.record.graph;
  const holder = enclosingLoop(tasks, task.id);
  const oldHolder = enclosingLoop(before.tasks, task.id);

  if (holder?.id === oldHolder?.id) return;
  const attempt = latestAttempt(before, task.id);

  if (attempt !== undefined && activeAttempt(attempt)) {
    const origin = attempt.dispatchedInLoop;

    const dispatched =
      origin == null ? "outside a Loop" : `in Loop ${origin.taskId}, Round ${origin.round}`;

    const keep = oldHolder === undefined ? "outside any Loop" : `in Loop ${oldHolder.id}`;

    d.reject(
      "E-LOOP-MOVE",
      `${task.id} has an active Attempt dispatched ${dispatched}`,
      `Keep ${task.id} ${keep}, or map a new Task where you need the work.`
    );

    return;
  }

  // A Loop declared or dropped in this plan is E-LOOP-STARTED's finding, not a move.
  const kept = (id: TaskId) => isLoop(before.tasks, id) && isLoop(tasks, id);

  for (const loop of [holder, oldHolder])
    if (loop !== undefined && kept(loop.id) && loopStarted(before, before.tasks, loop.id))
      d.reject(
        "E-LOOP-MOVE",
        `${task.id} cannot move into or out of Loop ${loop.id} after its Rounds began`,
        `Leave ${task.id} where it is, or map a new Task.`
      );
};

/** A Loop that is not running takes no new Tasks. */
const validateAdded = (d: GraphDecision, tasks: ReadonlyArray<Task>, task: Task) => {
  const holder = enclosingLoop(tasks, task.id);
  const status = holder === undefined ? undefined : loopOf(d.record.graph, holder.id)?.status;

  if (holder === undefined || status === undefined || status === "running") return;

  d.reject(
    "E-LOOP-CLOSED",
    `Loop ${holder.id} is ${status} and takes no new Tasks`,
    status === "capped" || status === "unchecked"
      ? `Raise its cap or recheck it with loop first, or map ${task.id} outside it.`
      : `Map ${task.id} outside ${holder.id}.`
  );
};

const validateStarted = (d: GraphDecision, tasks: ReadonlyArray<Task>, task: Task) => {
  validateDefinition(d, tasks, task);

  if (d.record.graph.tasks.some((t) => t.id === task.id)) validateMove(d, tasks, task);
  else validateAdded(d, tasks, task);
};

export const validateLoops = (d: GraphDecision, tasks: ReadonlyArray<Task>) => {
  for (const task of tasks) {
    if (task.canceled) continue;

    if (task.loop !== null) validateDeclared(d, tasks, task);
    validateStarted(d, tasks, task);
  }
};
