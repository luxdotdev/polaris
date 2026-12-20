/** Paired Sweeps at Plan (ENG-1088): the worker Tasks a review Task stands for, and their rules. */
import {
  compareModels,
  type HarnessKind,
  HarnessSelection,
  type ModelId,
  type ReasoningEffort,
  Task,
  TaskId,
  TaskSweep,
  type SweepPair,
} from "@polaris/protocol";
import { Predicate, Struct } from "effect";
import { daybreakFinding, normalizedPick, pairLabel, sameSelection } from "../daybreak.ts";
import type { GraphDecision } from "../decision.ts";

/** More pairs than this is a mistake, not a comparison: each one holds a worker slot. */
export const MAX_PAIRS = 8;

type Paired = Extract<NonNullable<Task["sweep"]>, { readonly _tag: "Paired" }>;

type Pair = Extract<NonNullable<Task["sweep"]>, { readonly _tag: "Pair" }>;

export const pairedOf = (task: Pick<Task, "sweep"> | undefined): Paired | null =>
  Predicate.isTagged(task?.sweep, "Paired") ? task.sweep : null;

export const pairOf = (task: Pick<Task, "sweep"> | undefined): Pair | null =>
  Predicate.isTagged(task?.sweep, "Pair") ? normalizedPick(task.sweep) : null;

/** A pair as a selection: its Harness and Model, and its effort when it names one. */
export const selectionOf = (pair: {
  readonly harness: HarnessKind;
  readonly model: ModelId;
  readonly daybreak?: boolean;
  readonly effort?: ReasoningEffort | null | undefined;
}): HarnessSelection => {
  const fields = Struct.pick(pair, ["harness", "model", "daybreak"]);

  return new HarnessSelection(pair.effort == null ? fields : { ...fields, effort: pair.effort });
};

/** The pairs were given different parts of the scope. */
export const partitioned = (sweep: Paired) =>
  new Set(sweep.pairs.map((pair) => pair.scope ?? sweep.scope)).size > 1;

const brief = (review: Task, sweep: Paired, pair: SweepPair) =>
  [
    `Sweep ${pair.scope ?? sweep.scope} for security flaws. You are one of ${sweep.pairs.length} agents ${partitioned(sweep) ? "each sweeping a part of" : "sweeping"} ${sweep.scope} for ${review.id}, each on its own Harness and Model; Polaris compares what each of you records.`,
    `Call sweep_start { scope: ${JSON.stringify(pair.scope ?? sweep.scope)} } before you look. Record each flaw with vulnerability_record as you find it, add proof with vulnerability_record { id, proof }, and end with sweep_finish { clean, notChecked }.`,
    `Work alone. Sweep from the code, not from what is already recorded: record what you find yourself, with the Severity you would give it. Don't message ${review.id}'s other workers or read their Agent Sessions, and write no report file: what you record with the Sweep tools is your report.`,
    `Stay in your own worktree. Don't open another pair's worktree, and don't read its branch or refs: no git log --all, git branch -a, or git show or git diff of a branch that isn't yours. Publish nothing until ${review.id} settles: no push, pull request, issue or comment about what you found.`,
    "Change no files. After sweep_finish, claim your branch's head as it is, with no commits, and name your Sweep's id in the summary.",
    review.brief,
  ]
    .filter((part) => part !== "")
    .join("\n\n");

/** The worker Tasks of a paired Sweeps review Task: one per pair, `<id>-1`, `<id>-2`, … */
export const pairTasks = (review: Task): ReadonlyArray<Task> => {
  const sweep = pairedOf(review);

  if (sweep === null) return [];

  return sweep.pairs.map(
    (pair, index) =>
      new Task({
        id: TaskId.make(`${review.id}-${index + 1}`),
        title: `${review.title} · ${pairLabel(pair)}`,
        kind: "task",
        deps: [],
        area: review.area,
        brief: brief(review, sweep, pair),
        criteria: review.criteria,
        suggested: selectionOf(pair),
        group: review.group,
        parent: review.id,
        inspect: null,
        sweep: TaskSweep.cases.Pair.make({
          of: review.id,
          scope: pair.scope ?? sweep.scope,
          harness: pair.harness,
          model: pair.model,
          ...Struct.pick(pair, ["daybreak"]),
          effort: pair.effort ?? null,
        }),
        revision: 0,
        canceled: false,
      })
  );
};

/** What a Lead's Add may not declare: only the Daemon declares a pair's worker Task. */
export const validateSweepAdd = (d: GraphDecision, task: Pick<Task, "id" | "sweep">) => {
  const pair = pairOf(task);

  if (pair !== null)
    d.reject(
      "E-SWEEP-PAIR",
      `${task.id} is declared as one pair's worker Task`,
      `Declare the review Task with sweep { _tag: Paired, scope, pairs }; Polaris declares its worker Tasks.`
    );
};

const validatePaired = (d: GraphDecision, task: Task, sweep: Paired) => {
  const seen: SweepPair[] = [];

  for (const raw of sweep.pairs) {
    const pair = normalizedPick(raw);
    const problem = daybreakFinding(pair);

    if (problem !== null) d.reject(problem.code, problem.message, problem.fix);

    const conflict = seen.find(
      (other) =>
        other.harness === pair.harness && compareModels(other.model, pair.model) !== "distinct"
    );

    if (conflict !== undefined) {
      d.reject(
        "E-SWEEP-PAIRS",
        `${task.id} needs distinct Models on ${pair.harness}: ${conflict.model} and ${pair.model} cannot be distinguished.`,
        "Declare the review with different Harnesses or distinct versioned Models. Daybreak alone doesn't distinguish them."
      );
      break;
    }

    seen.push(pair);
  }

  if (task.kind === "gate")
    d.reject(
      "E-SWEEP-GATE",
      `Gate ${task.id} cannot run paired Sweeps`,
      "Declare the review as a task and keep the Gate separate."
    );

  if (sweep.pairs.length < 2 || sweep.pairs.length > MAX_PAIRS)
    d.reject(
      "E-SWEEP-PAIRS",
      `${task.id} names ${sweep.pairs.length} Harness and Model pairs`,
      `Name 2 to ${MAX_PAIRS} pairs; for one agent, declare an ordinary Task.`
    );
};

const validatePair = (
  d: GraphDecision,
  tasks: ReadonlyMap<TaskId, Task>,
  task: Task,
  pair: Pair
) => {
  const fixed =
    task.kind === "task" &&
    task.parent === pair.of &&
    pairedOf(tasks.get(pair.of)) !== null &&
    task.suggested !== null &&
    sameSelection(task.suggested, pair);

  if (!fixed)
    d.reject(
      "E-SWEEP-PAIR",
      `${task.id} is a paired Sweeps worker of ${pair.of}: its parent, Harness, Model and Daybreak choice are fixed`,
      `Leave them as they are, or cancel ${pair.of} and declare the review Task again.`
    );
};

/** The graph's paired Sweeps hold together: a review Task's children are its pairs, unchanged. */
/** Every Task `task` waits on, through its dependencies' own. */
const waitsOn = (byId: ReadonlyMap<TaskId, Task>, task: Task): ReadonlySet<TaskId> => {
  const seen = new Set<TaskId>();
  const queue = [...task.deps];

  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(byId.get(id)?.deps ?? []));
  }

  return seen;
};

/** A pair that waited on another would start from its Claim and read its Logbook. */
const validateIndependent = (
  d: GraphDecision,
  byId: ReadonlyMap<TaskId, Task>,
  task: Task,
  pair: Pair
) => {
  const sibling = [...waitsOn(byId, task)].find((id) => pairOf(byId.get(id))?.of === pair.of);

  if (sibling !== undefined)
    d.reject(
      "E-SWEEP-INDEPENDENT",
      `${task.id} would wait on ${sibling}, another pair of ${pair.of}: each pair sweeps without the others' work`,
      `Take ${sibling} out of what ${task.id} depends on.`
    );
};

/** Check each selected review once, including direct and automatic worker Dispatch. */
export const validateSweepDispatch = (d: GraphDecision, ids: readonly TaskId[]) => {
  const byId = new Map(d.record.graph.tasks.map((task) => [task.id, task]));
  const reviews = new Set(ids.map((id) => pairOf(byId.get(id))?.of ?? id));

  for (const id of reviews) {
    const task = byId.get(id);
    const paired = pairedOf(task);

    if (task !== undefined && paired !== null) validatePaired(d, task, paired);
  }
};

export const validateSweeps = (d: GraphDecision, tasks: ReadonlyArray<Task>) => {
  const original = new Map(d.record.graph.tasks.map((task) => [task.id, task.revision]));
  const byId = new Map(tasks.map((task) => [task.id, task]));

  for (const task of tasks) {
    if (task.canceled) continue;

    const paired = pairedOf(task);
    const pair = pairOf(task);

    if (paired !== null && original.get(task.id) !== task.revision) validatePaired(d, task, paired);

    if (pair !== null) validateIndependent(d, byId, task, pair);

    if (pair !== null) validatePair(d, byId, task, pair);
    else if (task.parent !== null && pairedOf(byId.get(task.parent)) !== null)
      d.reject(
        "E-SWEEP-CHILD",
        `${task.parent} runs paired Sweeps: its children are its pairs' worker Tasks`,
        `Nest ${task.id} under another parent.`
      );
  }
};
