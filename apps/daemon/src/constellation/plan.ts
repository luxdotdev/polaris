import {
  ConstellationEvent,
  MessageTarget,
  PlanOperation,
  Task,
  taskIdPattern,
  type TaskId,
} from "@polaris/protocol";
import type { GraphCommand } from "../engine/constellation.inputs.ts";
import { plannedSelection, plannedSweep } from "./daybreak.ts";
import { validateFinal } from "./final.ts";
import { declaredTaskData, patchedTaskData, taskData } from "./data.ts";
import { stampRounds, validateLoops } from "./loop/plan.ts";
import { GraphDecision } from "./decision.ts";
import { frameInline } from "./delivery/framing.ts";
import { cancelBlockTarget } from "./blocked.ts";
import { latestAttempt } from "./projections.ts";
import { cancelSubtrees, effectiveDeps, validateParents } from "./parents.ts";
import { pairTasks, validateSweepAdd, validateSweeps } from "./sweeps/index.ts";
import { waitCycleKey, waitCycleMessage, waitGraph, waitPath } from "./waitGraph.ts";

const validateWaitCycles = (d: GraphDecision, tasks: ReadonlyArray<Task>) => {
  const edges = waitGraph(tasks, d.record.graph.attempts);
  const original = waitGraph(d.record.graph.tasks, d.record.graph.attempts);
  const cycles = new Set<string>();

  for (const [from, outgoing] of edges) {
    for (const edge of outgoing) {
      if (original.get(from)?.some((old) => old.target === edge.target)) continue;
      const path = waitPath(edges, edge.target, from);

      if (path === null) continue;
      const cycle = [from, ...path];
      const key = waitCycleKey(cycle);

      if (!cycles.has(key)) {
        cycles.add(key);
        d.reject(
          "E-DEP-CYCLE",
          waitCycleMessage(edges, cycle),
          "Remove a dependency or unblock an Attempt in this cycle."
        );
      }
    }
  }
};

/** A Task id as a refusal shows it: bare when valid, quoted when a proposal or legacy record carries any other text. */
export const taskRef = (id: string) => (taskIdPattern.test(id) ? id : frameInline(id));

const MAX_QUESTION_ID = 128;

/** A question id names the question in refusals, answers and receipts: the Task id rule, kept short. */
const validQuestionId = (id: string) => id.length <= MAX_QUESTION_ID && taskIdPattern.test(id);

const clipId = (id: string) =>
  id.length <= MAX_QUESTION_ID ? id : `${id.slice(0, MAX_QUESTION_ID)}…`;

/** A question id as a refusal shows it: bare when valid, quoted when a legacy record holds other text. */
export const questionRef = (id: string) => (validQuestionId(id) ? id : frameInline(clipId(id)));

/** `given` is the reference shown for `id`, with or without its quotes: how a long legacy id is copied. */
export const refersToQuestion = (given: string, id: string) =>
  given === questionRef(id) || given === clipId(id) || frameInline(given) === questionRef(id);

/** A new id has the shape Polaris gives one, with no room for a message in it (V-81). */
export const plainQuestionId = (id: string) => /^q\d{1,4}$/.test(id);

/** Refuses a question id a worker chose that breaks the rule; true when it may be used. */
export const validateQuestionId = (d: GraphDecision, id: string) => {
  if (plainQuestionId(id)) return true;
  d.reject(
    "E-QUESTION-ID",
    `Question id ${questionRef(id)} is not q and a number of at most four digits`,
    "Give each question an id such as q1, with a number you haven't used."
  );

  return false;
};

/** A new Task id names worktree and branch path components, so dispatch could not use any other (ENG-741). */
export const validateTaskId = (d: GraphDecision, id: string, fix: string) => {
  if (!taskIdPattern.test(id))
    d.reject(
      "E-TASK-ID",
      `Task id ${frameInline(id)} may contain only letters, digits, - and _`,
      fix
    );
};

const suggestedId = (id: string) => id.replace(/[^A-Za-z0-9_-]+/g, "-");

/** A proposal's id, deps and parent follow plan's rule, refused when the worker proposes (ENG-1293). */
type TaskDefinitionIds = {
  readonly id: string;
  readonly deps?: ReadonlyArray<string> | undefined;
  readonly parent?: string | null | undefined;
};

export const validateProposedIds = (d: GraphDecision, task: TaskDefinitionIds) => {
  for (const id of [task.id, ...(task.deps ?? []), ...(task.parent == null ? [] : [task.parent])])
    validateTaskId(
      d,
      id,
      "Propose again with an id, deps and parent made of letters, digits, - and _ only."
    );
};

/** Validate the resulting graph, so forward references and removing a dependency in the same batch work. */
export const validateGraph = (d: GraphDecision, tasks: ReadonlyArray<Task>) => {
  validateParents(d, tasks);
  validateLoops(d, tasks);
  validateSweeps(d, tasks);
  validateFinal(d, tasks);
  const byId = new Map(tasks.map((task) => [task.id, task]));

  for (const task of tasks.filter((t) => !t.canceled)) {
    if (task.kind === "gate" && task.inspect !== null)
      d.reject(
        "E-INSPECT-GATE",
        `Gate ${taskRef(task.id)} cannot be marked for Inspection`,
        `Remove inspect from ${taskRef(task.id)}; the Lead carries a Gate itself.`
      );

    for (const dep of effectiveDeps(tasks, task.id)) {
      const dependency = byId.get(dep);

      const [id, ref] = [taskRef(task.id), taskRef(dep)];

      if (dependency === undefined)
        d.reject(
          "E-DEP-UNKNOWN",
          `${id} depends on unknown Task ${ref}`,
          `Add ${ref} or remove it from ${id}'s dependencies.`
        );
      else if (dependency.canceled)
        d.reject(
          "E-CANCEL-DEPENDENTS",
          `${ref} is canceled but ${id} depends on it`,
          `Remove ${ref} from ${id}, or cancel ${id} in the same batch.`
        );
    }
  }

  validateWaitCycles(d, tasks);
};

/** Add a Task and, for a paired Sweeps review Task, its pairs' worker Tasks (`sweeps/`). */
const declare = (d: GraphDecision, candidate: Map<TaskId, Task>, task: Task) => {
  validateSweepAdd(d, task);
  candidate.set(task.id, task);

  for (const worker of pairTasks(task)) {
    if (candidate.has(worker.id))
      d.reject(
        "E-TASK-EXISTS",
        `Task ${worker.id}, the id of one of ${task.id}'s worker Tasks, already exists`,
        `Declare the review Task under an id other than ${task.id}.`
      );
    else candidate.set(worker.id, worker);
  }
};

/** A Navigator never edits the graph: its start carries a brief, and the new Lead plans (ADR 0124). */
const refuseNavigatorGraph = (d: GraphDecision, command: GraphCommand<"Plan">) => {
  if (
    command.start !== undefined &&
    d.record.graph.settings.navigator === true &&
    command.operations.length > 0
  )
    d.reject(
      "E-NAVIGATOR-GRAPH",
      "This start makes you a Navigator (the Host's Navigator setting is on), and a Navigator's start can't add, edit or cancel Tasks: its new Lead owns the graph",
      "Either hand the plan to a new Lead: call plan with start { name, brief } and operations [], putting the Tasks you want in brief. Or lead it yourself: call plan again with start.settings { navigator: false } and the same operations."
    );
};

export const plan = (d: GraphDecision, command: GraphCommand<"Plan">) => {
  refuseNavigatorGraph(d, command);
  const by = d.ctx.binding.kind === "user" ? "user" : "lead";
  const candidate = new Map(d.record.graph.tasks.map((task) => [task.id, task]));
  const changed = new Set<TaskId>();
  const added = new Set<TaskId>();
  const cancelRoots = new Set<TaskId>();

  for (const op of command.operations) {
    const id = PlanOperation.match(op, {
      Add: ({ task }) => task.id,
      Edit: ({ taskId }) => taskId,
      Cancel: ({ taskId }) => taskId,
    });

    if (changed.has(id)) {
      d.reject(
        "E-PLAN-DUPLICATE",
        `Task ${id} occurs twice in the batch`,
        "Use one operation per Task."
      );
      continue;
    }

    changed.add(id);
    const current = candidate.get(id);
    PlanOperation.match(op, {
      Add: ({ task }) => {
        validateTaskId(d, id, `Declare ${frameInline(id)} with an id such as ${suggestedId(id)}.`);

        if (current !== undefined)
          d.reject(
            "E-TASK-EXISTS",
            `Task ${id} already exists`,
            `Edit ${id} at revision ${current.revision}.`
          );
        else {
          const declared = new Task({
            ...taskData(task),
            suggested: plannedSelection(d, task.suggested),
            sweep: plannedSweep(task.sweep),
            revision: 0,
            canceled: false,
          });

          declare(d, candidate, declared);

          for (const each of [declared, ...pairTasks(declared)]) added.add(each.id);
        }
      },
      Edit: ({ task, revision }) => {
        if (current === undefined)
          d.reject("E-TASK-UNKNOWN", `Task ${id} does not exist`, `Add ${id} first.`);
        else if (current.revision !== revision)
          d.reject(
            "E-REVISION",
            `Task ${id} is at revision ${current.revision}`,
            "Read status and retry with the current Task revision."
          );
        else if ((task.id !== undefined && task.id !== id) || current.canceled)
          d.reject(
            "E-TASK-EDIT",
            `Task ${id} cannot be renamed or revived`,
            "Declare a new Task with a new id."
          );
        else
          candidate.set(
            id,
            new Task({
              ...patchedTaskData(current, task),
              suggested:
                task.suggested === undefined
                  ? current.suggested
                  : plannedSelection(d, task.suggested),
              revision: revision + 1,
              canceled: false,
            })
          );
      },
      Cancel: ({ revision }) => {
        if (current === undefined)
          d.reject(
            "E-TASK-UNKNOWN",
            `Task ${id} does not exist`,
            "Read status for the current Task ids."
          );
        else if (current.revision !== revision)
          d.reject(
            "E-REVISION",
            `Task ${id} is at revision ${current.revision}`,
            "Read status and retry with the current Task revision."
          );
        else cancelRoots.add(id);
      },
    });
  }

  for (const resource of command.resources) {
    if (resource.name === "__workers")
      d.reject(
        "E-RESOURCE-RESERVED",
        "__workers is the reserved worker slot resource",
        "Change the worker cap in Host settings."
      );

    const holders =
      d.ctx.resourceHolders.find(
        (held) => held.hostId === resource.hostId && held.name === resource.name
      )?.holders ?? 0;

    if (resource.capacity < holders)
      d.reject(
        "E-RESOURCE-CAPACITY",
        `${resource.name} has ${holders} active holders`,
        "Release holders before reducing capacity below that count."
      );
  }

  stampRounds(d.record.graph, candidate, added);
  const cancellations = cancelSubtrees(d, candidate, cancelRoots);
  const declarations = new Map(candidate);

  for (const task of cancellations)
    candidate.set(
      task.id,
      new Task({ ...declaredTaskData(task), revision: task.revision + 1, canceled: true })
    );
  validateGraph(d, [...candidate.values()]);

  if (d.findings.length > 0) return;

  for (const op of command.operations)
    PlanOperation.match(op, {
      Add: ({ task }) => {
        const next = declarations.get(task.id);

        // A pair's worker Task is emitted as the candidate holds it: stamped with its Round.
        for (const declared of next === undefined ? [] : [next, ...pairTasks(next)])
          d.emit(
            ConstellationEvent.cases.TaskDeclared.make({
              ...d.fields(),
              by,
              task: declarations.get(declared.id) ?? declared,
            })
          );
      },
      Edit: ({ taskId }) => {
        const old = d.record.graph.tasks.find((task) => task.id === taskId);
        const task = declarations.get(taskId);

        if (task === undefined) return;
        d.emit(ConstellationEvent.cases.TaskEdited.make({ ...d.fields(), by, task }));
        const worker = latestAttempt(d.record.graph, taskId);

        if (worker?.state === "working" && old?.brief !== task.brief) {
          const fields = d.fields();
          d.emit(
            ConstellationEvent.cases.OperatorMessageSent.make({
              ...fields,
              id: `${fields.constellationId}:${fields.revision}:brief`,
              target: MessageTarget.cases.Worker.make({ attemptId: worker.id }),
              authority: "conversation",
              text: task.brief,
              by,
              actor: d.actor(),
              questionId: null,
            })
          );
        }
      },
      Cancel: () => {},
    });

  for (const task of cancellations) cancelBlockTarget(d, task.id, task.revision + 1);
};
